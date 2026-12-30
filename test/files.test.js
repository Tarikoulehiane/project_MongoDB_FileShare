const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { openAsBlob, createReadStream } = require('node:fs');
const { mkdtemp, open, rm, rmdir } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const app = require('../app');
const connectDB = require('../config/db');
const getJwtSecret = require('../config/jwt');
const { deleteFile, ensureFileIndexes, initializeDownloadCounts } = require('../services/gridfs');
const { ensureUploadIndexes, chunkSize } = require('../services/uploads');
const User = require('../models/User');
const Report = require('../models/Report');

require('dotenv').config({ path: path.join(__dirname, '../.env'), quiet: true });

const MIO = 1024 * 1024;

async function sha256(stream) {
  const hash = createHash('sha256');
  for await (const buffer of stream) hash.update(buffer);
  return hash.digest('hex');
}

test('CRUD des fichiers GridFS et droits d’accès', async (t) => {
  process.env.MAX_UPLOAD_MIB = '18';
  const secret = getJwtSecret();
  const accountIds = [];
  const fileIds = [];
  const reportIds = [];
  const uploadIds = [];
  await connectDB();
  t.after(async () => {
    try {
      // Ne nettoyer que les identifiants renvoyés par les créations de cette suite.
      for (const fileId of fileIds) await deleteFile(fileId);
      const db = mongoose.connection.db;
      await db.collection('upload_parts').deleteMany({ uploadId: { $in: uploadIds } });
      await db.collection('upload_sessions').deleteMany({ _id: { $in: uploadIds } });
      await Report.deleteMany({ _id: { $in: reportIds } });
      await User.deleteMany({ _id: { $in: accountIds } });
    } finally {
      await mongoose.disconnect();
    }
  });
  await User.init();
  await Report.init();
  await ensureFileIndexes();
  await ensureUploadIndexes();
  const passwordHash = await bcrypt.hash(randomUUID(), 12);

  async function createAccount(role) {
    const user = await User.create({
      nom: 'Test GridFS',
      email: `gridfs-${randomUUID()}@fileshare.test`,
      passwordHash,
      role,
    });
    accountIds.push(user._id);
    return jwt.sign({}, secret, { subject: String(user._id), expiresIn: '5m' });
  }

  const owner = await createAccount('user');
  const other = await createAccount('user');
  const admin = await createAccount('admin');
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const base = origin + '/api/files';
  const directory = await mkdtemp(path.join(os.tmpdir(), 'fileshare-crud-'));
  const source = path.join(directory, 'source.bin');
  t.after(async () => {
    await rm(source, { force: true });
    await rmdir(directory);
  });

  async function request(token, suffix = '', options = {}) {
    const response = await fetch(base + suffix, {
      ...options,
      headers: { ...options.headers, ...(token && { Authorization: `Bearer ${token}` }) },
    });
    if (suffix === '' && options.method === 'POST' && response.status === 201) {
      fileIds.push((await response.clone().json())._id);
    }
    return response;
  }

  function patch(token, id, visibility) {
    return request(token, `/${id}/visibility`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ visibility }),
    });
  }

  async function listed(token, id) {
    const response = await request(token);
    assert.equal(response.status, 200);
    return (await response.json()).some((file) => file._id === id);
  }

  let id;
  await t.test('protège les cinq routes avant tout traitement', async () => {
    const target = String(new mongoose.Types.ObjectId());
    for (const [method, suffix] of [
      ['POST', ''], ['GET', ''], ['GET', `/${target}/download`],
      ['PATCH', `/${target}/visibility`], ['DELETE', `/${target}`],
    ]) {
      assert.equal((await request(null, suffix, { method })).status, 401);
    }
  });

  await t.test('stocke et restitue en streaming un fichier privé de 17 Mio', async () => {
    const handle = await open(source, 'w');
    try {
      await handle.write(Buffer.from('FileShare'));
      await handle.truncate(17 * MIO);
    } finally {
      await handle.close();
    }
    const form = new FormData();
    form.set('file', await openAsBlob(source), 'test-http-17mio.bin');
    const upload = await request(owner, '', { method: 'POST', body: form });
    assert.equal(upload.status, 201);
    const file = await upload.json();
    id = file._id;
    assert.equal(file.length, 17 * MIO);
    assert.equal(file.metadata.ownerId, String(accountIds[0]));
    assert.equal(file.metadata.visibility, 'private');
    assert.equal(Object.hasOwn(file, 'shareUrl'), false);

    const response = await request(owner, `/${id}/download`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-disposition'), /^attachment/);
    assert.equal(Number(response.headers.get('content-length')), 17 * MIO);
    assert.equal(await sha256(response.body), await sha256(createReadStream(source)));
  });

  await t.test('filtre les listes et interdit le téléchargement privé aux autres', async () => {
    assert.ok(await listed(owner, id));
    assert.ok(!(await listed(other, id)));
    assert.ok(await listed(admin, id));
    assert.equal((await request(other, `/${id}/download`)).status, 403);
  });

  await t.test('réserve l’import aux utilisateurs et joint uniquement l’identité du propriétaire pour l’admin', async () => {
    const form = new FormData();
    form.set('file', new Blob(['test']), 'admin.txt');
    assert.equal((await request(admin, '', { method: 'POST', body: form })).status, 403);
    const adminFiles = await (await request(admin)).json();
    const ownerRecord = await User.findById(accountIds[0]);
    assert.deepEqual(adminFiles.find((file) => file._id === id).owner, {
      nom: ownerRecord.nom, email: ownerRecord.email,
    });
    const userFiles = await (await request(owner)).json();
    assert.equal(Object.hasOwn(userFiles.find((file) => file._id === id), 'owner'), false);
    assert.equal(await mongoose.connection.db.collection('fs.files')
      .countDocuments({ 'metadata.ownerId': accountIds[2] }), 0);
  });

  await t.test('autorise la lecture publique mais réserve les mutations au propriétaire ou à l’admin', async () => {
    assert.equal((await patch(other, id, 'public')).status, 403);
    assert.equal((await patch(owner, id, 'invalid')).status, 400);
    const published = await patch(owner, id, 'public');
    assert.equal(published.status, 200);
    assert.equal((await published.json()).metadata.visibility, 'public');
    assert.ok(await listed(other, id));
    const download = await request(other, `/${id}/download`);
    assert.equal(download.status, 200);
    await download.body.cancel();
    assert.equal((await patch(other, id, 'private')).status, 403);
    assert.equal((await request(other, `/${id}`, { method: 'DELETE' })).status, 403);
    assert.equal((await patch(admin, id, 'private')).status, 200);
    const adminDownload = await request(admin, `/${id}/download`);
    assert.equal(adminDownload.status, 200);
    await adminDownload.body.cancel();
  });

  await t.test('supprime le document et ses chunks, puis renvoie 404', async () => {
    const fileId = new mongoose.Types.ObjectId(id);
    const chunks = mongoose.connection.db.collection('fs.chunks');
    assert.ok(await chunks.countDocuments({ files_id: fileId }) > 0);
    assert.equal((await request(admin, `/${id}`, { method: 'DELETE' })).status, 204);
    assert.equal(await chunks.countDocuments({ files_id: fileId }), 0);
    assert.equal((await request(owner, `/${id}/download`)).status, 404);
    assert.equal((await request(owner, '/invalide/download')).status, 400);
  });

  await t.test('refuse un propriétaire fourni et un upload au-delà de la limite', async () => {
    const spoofed = new FormData();
    spoofed.set('file', new Blob(['test']), 'spoof.txt');
    spoofed.set('ownerId', String(accountIds[1]));
    assert.equal((await request(owner, '', { method: 'POST', body: spoofed })).status, 400);

    process.env.MAX_UPLOAD_MIB = '1';
    const form = new FormData();
    form.set('file', await openAsBlob(source), 'trop-gros.bin');
    assert.equal((await request(owner, '', { method: 'POST', body: form })).status, 413);
    assert.equal(await mongoose.connection.db.collection('fs.files')
      .countDocuments({ 'metadata.ownerId': accountIds[0] }), 0);
  });

  await t.test('renomme uniquement le fichier du propriétaire sans changer son lien ni ses chunks', async () => {
    const content = 'Contenu à conserver après renommage';
    const form = new FormData();
    form.set('file', new Blob([content]), 'avant.txt');
    form.set('visibility', 'public');
    const uploaded = await request(owner, '', { method: 'POST', body: form });
    assert.equal(uploaded.status, 201);
    const file = await uploaded.json();
    const _id = new mongoose.Types.ObjectId(file._id);
    const db = mongoose.connection.db;
    const documents = db.collection('fs.files');
    const chunks = db.collection('fs.chunks');
    const findChunks = () => chunks.find({ files_id: _id }).sort({ n: 1 }).toArray();
    const before = await documents.findOne({ _id });
    const originalChunks = await findChunks();
    assert.ok(originalChunks.length > 0);
    const rename = (token, filename) => request(token, `/${file._id}/rename`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename }),
    });

    assert.equal((await rename(null, 'apres.txt')).status, 401);
    assert.equal((await rename(other, 'apres.txt')).status, 403);
    assert.equal((await rename(admin, 'apres.txt')).status, 403);
    for (const invalid of ['', '../apres.txt', 'dossier\\apres.txt', 'apres\n.txt', 'apres.pdf',
      'x'.repeat(252) + '.txt']) {
      assert.equal((await rename(owner, invalid)).status, 400);
    }
    assert.deepEqual(await documents.findOne({ _id }), before);

    const response = await rename(owner, 'apres.txt');
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ...file, filename: 'apres.txt' });
    assert.deepEqual(await documents.findOne({ _id }), { ...before, filename: 'apres.txt' });
    assert.deepEqual(await findChunks(), originalChunks);
    const authenticated = await request(owner, `/${file._id}/download`);
    const shared = await fetch(origin + file.shareUrl);
    for (const download of [authenticated, shared]) {
      assert.equal(download.status, 200);
      assert.match(download.headers.get('content-disposition'), /^attachment; filename=(?:"apres\.txt"|apres\.txt)$/);
      assert.deepEqual(Buffer.from(await download.arrayBuffer()), Buffer.from(content));
    }
  });

  await t.test('partage public sans jeton, puis révocation du même lien', async () => {
    const content = 'Contenu partagé par FileShare';
    const form = new FormData();
    form.set('file', new Blob([content]), 'partage.txt');
    form.set('visibility', 'public');
    const uploaded = await request(owner, '', { method: 'POST', body: form });
    assert.equal(uploaded.status, 201);
    const shared = await uploaded.json();
    const sharePath = `/share/${shared._id}`;
    assert.equal(shared.shareUrl, sharePath);

    // Le fichier public du propriétaire reste dans Mes fichiers, pas dans Fichiers publics.
    const ownList = await request(owner, '?scope=own');
    assert.equal(ownList.status, 200);
    assert.ok((await ownList.json()).some((file) => file._id === shared._id));
    const ownerPublicList = await request(owner, '?scope=public');
    assert.equal(ownerPublicList.status, 200);
    assert.ok(!(await ownerPublicList.json()).some((file) => file._id === shared._id));
    const otherPublicList = await request(other, '?scope=public');
    assert.equal(otherPublicList.status, 200);
    assert.ok((await otherPublicList.json()).some((file) => file._id === shared._id));
    const otherOwnList = await request(other, '?scope=own');
    assert.equal(otherOwnList.status, 200);
    assert.ok(!(await otherOwnList.json()).some((file) => file._id === shared._id));

    const list = await (await request(other)).json();
    assert.equal(list.find((file) => file._id === shared._id).shareUrl, sharePath);
    const download = await fetch(origin + sharePath);
    assert.equal(download.status, 200);
    assert.match(download.headers.get('cache-control'), /no-store/);
    assert.equal(await download.text(), content);

    const changed = await patch(owner, shared._id, 'private');
    assert.equal(changed.status, 200);
    assert.equal(Object.hasOwn(await changed.json(), 'shareUrl'), false);
    assert.equal((await fetch(origin + sharePath)).status, 404);
    const privateDownload = await request(owner, `/${shared._id}/download`);
    assert.equal(privateDownload.status, 200);
    assert.equal(await privateDownload.text(), content);
    const privateList = await (await request(owner)).json();
    assert.equal(Object.hasOwn(privateList.find((file) => file._id === shared._id), 'shareUrl'), false);
  });

  await t.test('compte seulement les téléchargements réussis, même simultanés', async (subtest) => {
    const form = new FormData();
    form.set('file', new Blob(['Compteur de test']), 'compteur.txt');
    const uploaded = await request(owner, '', { method: 'POST', body: form });
    assert.equal(uploaded.status, 201);
    const file = await uploaded.json();
    assert.equal(file.metadata.downloadCount, 0);
    const files = mongoose.connection.db.collection('fs.files');
    const _id = new mongoose.Types.ObjectId(file._id);
    const count = async () => (await files.findOne({ _id })).metadata.downloadCount;
    const downloadPath = `/${file._id}/download`;
    const sharePath = origin + '/share/' + file._id;

    assert.equal((await request(other, downloadPath)).status, 403);
    assert.equal((await fetch(sharePath)).status, 404);
    assert.equal((await request(owner, downloadPath, { method: 'HEAD' })).status, 200);
    assert.ok(await listed(owner, file._id));
    assert.equal(await count(), 0);

    assert.equal((await patch(owner, file._id, 'public')).status, 200);
    assert.equal((await fetch(sharePath, { method: 'HEAD' })).status, 200);
    assert.equal(await count(), 0);
    await Promise.all(Array.from({ length: 8 }, async (_, index) => {
      const response = await (index % 2 ? fetch(sharePath) : request(owner, downloadPath));
      assert.equal(response.status, 200);
      assert.equal(await response.text(), 'Compteur de test');
    }));
    // Les incréments suivent la fin des flux HTTP, pas la réception des en-têtes.
    await t.waitFor(async () => assert.equal(await count(), 8));
    // Exercer la migration sur la seule fixture, pas sur les fichiers déjà présents.
    const updateMany = mongoose.mongo.Collection.prototype.updateMany;
    subtest.mock.method(mongoose.mongo.Collection.prototype, 'updateMany', function (filter, ...args) {
      assert.equal(this.collectionName, 'fs.files');
      return updateMany.call(this, { ...filter, _id }, ...args);
    });
    await initializeDownloadCounts();
    assert.equal(await count(), 8);
    await files.updateOne({ _id }, { $unset: { 'metadata.downloadCount': '' } });
    await initializeDownloadCounts();
    assert.equal(await count(), 0);
  });

  await t.test('signale un fichier public et conserve l’historique après modération', async () => {
    const form = new FormData();
    form.set('file', new Blob(['Document à examiner']), 'a-examiner.txt');
    const uploaded = await request(owner, '', { method: 'POST', body: form });
    assert.equal(uploaded.status, 201);
    const file = await uploaded.json();
    const chunks = mongoose.connection.db.collection('fs.chunks');
    const chunkFilter = { files_id: new mongoose.Types.ObjectId(file._id) };
    assert.ok(await chunks.countDocuments(chunkFilter) > 0);

    async function reportRequest(token, suffix, method, body) {
      const response = await fetch(origin + '/api/reports' + suffix, {
        method,
        headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (suffix === '' && method === 'POST' && response.status === 201) {
        reportIds.push((await response.clone().json())._id);
      }
      return response;
    }
    const payload = { fileId: file._id, reason: 'dangerous' };
    const submit = (token, body = payload) => reportRequest(token, '', 'POST', body);
    const moderate = (token, id, status) => reportRequest(token, `/${id}/status`, 'PATCH', { status });
    assert.equal((await submit(null)).status, 401);
    assert.equal((await submit(other)).status, 404);
    assert.equal((await submit(other, { ...payload, fileId: String(new mongoose.Types.ObjectId()) })).status, 404);
    assert.equal((await submit(other, { ...payload, fileId: 'incorrect' })).status, 400);
    assert.equal((await submit(other, { ...payload, reason: 'incorrect' })).status, 400);
    assert.equal((await patch(owner, file._id, 'public')).status, 200);
    assert.equal((await submit(owner)).status, 403);
    assert.equal((await submit(other, { ...payload, reporterId: String(accountIds[0]) })).status, 400);

    const attempts = await Promise.all([submit(other), submit(other)]);
    assert.deepEqual(attempts.map(({ status }) => status).sort(), [201, 409]);
    const report = await attempts.find(({ status }) => status === 201).json();
    assert.equal(report.status, 'pending');
    assert.equal(report.reporterId, String(accountIds[1]));
    assert.equal((await reportRequest(other, '', 'GET')).status, 403);
    assert.equal((await moderate(other, report._id, 'dismissed')).status, 403);
    assert.equal((await request(other, `/${file._id}`, { method: 'DELETE' })).status, 403);

    async function moderationList() {
      const response = await reportRequest(admin, '', 'GET');
      assert.equal(response.status, 200);
      return response.json();
    }
    const joined = (await moderationList()).find((entry) => entry._id === report._id);
    const identity = async (id) => {
      const { nom, email } = await User.findById(id);
      return { nom, email };
    };
    assert.equal(joined.file.filename, file.filename);
    assert.deepEqual(joined.owner, await identity(accountIds[0]));
    assert.deepEqual(joined.reporter, await identity(accountIds[1]));
    assert.equal(Object.hasOwn(joined.file, 'passwordHash'), false);

    const dismissed = await moderate(admin, report._id, 'dismissed');
    assert.equal(dismissed.status, 200);
    assert.ok((await dismissed.json()).resolvedAt);
    assert.equal((await moderate(admin, report._id, 'dismissed')).status, 409);
    assert.equal((await submit(other)).status, 409);
    const review = await request(admin, `/${file._id}/download`);
    assert.equal(review.status, 200);
    assert.match(review.headers.get('content-disposition'), /^attachment/);
    assert.equal(await review.text(), 'Document à examiner');

    const thirdUser = await createAccount('user');
    assert.equal((await submit(thirdUser)).status, 201);
    assert.equal((await request(admin, `/${file._id}`, { method: 'DELETE' })).status, 204);
    assert.equal(await chunks.countDocuments(chunkFilter), 0);
    const history = (await moderationList()).filter((entry) => entry.fileId === file._id);
    assert.equal(history.length, 2);
    for (const entry of history) {
      assert.equal(entry.status, 'resolved');
      assert.ok(entry.resolvedAt);
      assert.equal(entry.file, null);
      assert.equal(entry.owner, null);
      assert.ok(entry.reporter.email);
    }
  });

  await t.test('refuse un fichier initialement privé et valide les identifiants du lien', async () => {
    const form = new FormData();
    form.set('file', new Blob(['Privé']), 'prive.txt');
    const uploaded = await request(owner, '', { method: 'POST', body: form });
    assert.equal(uploaded.status, 201);
    const file = await uploaded.json();
    assert.equal((await fetch(`${origin}/share/${file._id}`)).status, 404);
    assert.equal((await fetch(`${origin}/share/${new mongoose.Types.ObjectId()}`)).status, 404);
    assert.equal((await fetch(`${origin}/share/invalide`)).status, 400);
  });

  function chunkRequest(token, suffix, method, body, headers = {}) {
    return fetch(origin + '/api/uploads' + suffix, {
      method, body, headers: { ...headers, ...(token && { Authorization: `Bearer ${token}` }) },
    });
  }

  async function beginUpload(token, size) {
    const response = await chunkRequest(token, '', 'POST', JSON.stringify({
      filename: 'fractionne.bin', mimeType: 'application/octet-stream', visibility: 'private', size,
    }), { 'Content-Type': 'application/json' });
    if (response.status !== 201) return response;
    const session = await response.clone().json();
    uploadIds.push(new mongoose.Types.ObjectId(session.id));
    fileIds.push(session.id);
    return response;
  }

  async function putPart(token, id, index, blob, hash) {
    const form = new FormData();
    form.append('chunk', blob, 'chunk.bin');
    const digest = hash ?? createHash('sha256').update(Buffer.from(await blob.arrayBuffer())).digest('hex');
    return chunkRequest(token, `/${id}/chunks/${index}`, 'PUT', form, { 'X-Chunk-SHA256': digest });
  }

  const finish = (token, id) => chunkRequest(token, `/${id}/complete`, 'POST');
  const parts = () => mongoose.connection.db.collection('upload_parts');
  const staged = (id) => parts().countDocuments({ uploadId: new mongoose.Types.ObjectId(id) });

  await t.test('assemble une seule fois un import fractionné de 17 Mio et préserve son SHA-256', async () => {
    process.env.MAX_UPLOAD_MIB = '100';
    const original = await openAsBlob(source);
    assert.ok(original.size > 16 * MIO);
    const started = await beginUpload(owner, original.size);
    assert.equal(started.status, 201);
    const { id, chunkSize: size } = await started.json();
    assert.equal(size, 3 * MIO);
    for (let offset = 0, index = 0; offset < original.size; offset += size, index += 1) {
      const response = await putPart(owner, id, index, original.slice(offset, offset + size));
      assert.equal(response.status, 204);
    }
    const attempts = await Promise.all([finish(owner, id), finish(owner, id)]);
    assert.equal(attempts.filter((response) => response.status === 201).length, 1);
    assert.ok(attempts.every((response) => [200, 201, 409].includes(response.status)));
    const replay = await finish(owner, id);
    assert.equal(replay.status, 200);
    assert.equal((await replay.json())._id, id);
    assert.equal(await staged(id), 0);
    const download = await request(owner, `/${id}/download`);
    assert.equal(download.status, 200);
    assert.equal(await sha256(download.body), await sha256(createReadStream(source)));
  });

  await t.test('refuse les morceaux invalides, l’import incomplet et les accès non autorisés', async () => {
    assert.equal((await beginUpload(null, 1)).status, 401);
    assert.equal((await beginUpload(admin, 1)).status, 403);
    assert.equal((await beginUpload(owner, 100 * MIO + 1)).status, 413);
    const { id } = await (await beginUpload(owner, chunkSize + 1)).json();
    const first = new Blob([Buffer.alloc(chunkSize, 1)]);
    const last = new Blob(['x']);
    assert.equal((await putPart(other, id, 0, first)).status, 404);
    assert.equal((await finish(other, id)).status, 404);
    assert.equal((await putPart(owner, id, 1, last)).status, 409);
    assert.equal((await putPart(owner, id, 0, first, '0'.repeat(64))).status, 400);
    assert.equal((await putPart(owner, id, 0, first)).status, 204);
    assert.equal((await putPart(owner, id, 0, first)).status, 204);
    assert.equal((await putPart(owner, id, 0, new Blob([Buffer.alloc(chunkSize, 2)]))).status, 409);
    assert.equal(await staged(id), 1);
    assert.equal((await finish(owner, id)).status, 409);
    assert.equal((await chunkRequest(other, `/${id}`, 'DELETE')).status, 404);
    assert.equal((await chunkRequest(owner, `/${id}`, 'DELETE')).status, 204);
    assert.equal(await staged(id), 0);
    assert.equal((await finish(owner, id)).status, 409);
  });

  await t.test('nettoie les morceaux temporaires et GridFS après une finalisation corrompue', async () => {
    const { id } = await (await beginUpload(owner, 1)).json();
    assert.equal((await putPart(owner, id, 0, new Blob(['x']))).status, 204);
    const _id = new mongoose.Types.ObjectId(id);
    await parts().updateOne({ uploadId: _id, index: 0 }, { $set: { hash: '0'.repeat(64) } });
    assert.equal((await finish(owner, id)).status, 422);
    assert.equal(await staged(id), 0);
    const db = mongoose.connection.db;
    assert.equal(await db.collection('fs.files').countDocuments({ _id }), 0);
    assert.equal(await db.collection('fs.chunks').countDocuments({ files_id: _id }), 0);
  });

  await t.test('refuse un import expiré et récupère les morceaux d’une finalisation interrompue', async () => {
    const { id } = await (await beginUpload(owner, 1)).json();
    assert.equal((await putPart(owner, id, 0, new Blob(['x']))).status, 204);
    const _id = new mongoose.Types.ObjectId(id);
    const db = mongoose.connection.db;
    const sessions = db.collection('upload_sessions');
    const chunks = db.collection('fs.chunks');
    for (const [collection, key] of [[sessions, 'purgeAt'], [parts(), 'expiresAt']]) {
      assert.ok((await collection.indexes()).some(index => index.key[key] === 1 && index.expireAfterSeconds === 0));
    }
    await sessions.updateOne({ _id }, { $set: { expiresAt: new Date(0) } });
    assert.equal((await finish(owner, id)).status, 409);

    // Simuler une fonction arrêtée après une écriture GridFS, avant son document final.
    await sessions.updateOne({ _id }, {
      $set: { state: 'finalizing', leaseUntil: new Date(0) }, $unset: { purgeAt: '' },
    });
    await chunks.insertOne({ files_id: _id, n: 0, data: Buffer.from('x') });
    assert.equal((await beginUpload(owner, 0)).status, 201);
    assert.equal((await sessions.findOne({ _id })).state, 'failed');
    assert.equal(await staged(id), 0);
    assert.equal(await chunks.countDocuments({ files_id: _id }), 0);
  });
});
