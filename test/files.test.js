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
const { deleteFile, ensureFileIndexes } = require('../services/gridfs');
const User = require('../models/User');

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
  await connectDB();
  t.after(async () => {
    try {
      // Les propriétaires générés pour ce test ne peuvent référencer aucun fichier préexistant.
      const files = mongoose.connection.db.collection('fs.files');
      for await (const { _id } of files.find({ 'metadata.ownerId': { $in: accountIds } })) {
        await deleteFile(_id);
      }
      await User.deleteMany({ _id: { $in: accountIds } });
    } finally {
      await mongoose.disconnect();
    }
  });
  await User.init();
  await ensureFileIndexes();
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

  function request(token, suffix = '', options = {}) {
    return fetch(base + suffix, {
      ...options,
      headers: { ...options.headers, ...(token && { Authorization: `Bearer ${token}` }) },
    });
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
});
