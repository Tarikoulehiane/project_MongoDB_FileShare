const assert = require('node:assert/strict');
const { createHash, randomBytes, randomUUID } = require('node:crypto');
const { createReadStream, createWriteStream } = require('node:fs');
const { mkdtemp, rm, rmdir } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');
const mongoose = require('mongoose');
const connectDB = require('../config/db');
const User = require('../models/User');
const { storeFile, getFileMetadata, openFileStream } = require('../services/gridfs');

require('dotenv').config({ path: path.join(__dirname, '../.env'), quiet: true });

const MIO = 1024 * 1024;
const FILE_SIZE = 17 * MIO;
const CHUNK_SIZE = 255 * 1024;
const MIME_TYPE = 'application/octet-stream';

function* generateFile() {
  for (let size = 0; size < FILE_SIZE; size += MIO) {
    yield randomBytes(MIO);
  }
}

async function sha256(stream) {
  const hash = createHash('sha256');
  for await (const chunk of stream) {
    hash.update(chunk);
  }
  return hash.digest('hex');
}

async function testGridFS() {
  await connectDB();
  const owner = await User.exists({ email: 'user@fileshare.test' });
  assert.ok(owner, 'Compte de test user@fileshare.test introuvable.');

  const directory = await mkdtemp(path.join(os.tmpdir(), 'fileshare-gridfs-'));
  const filename = `test-gridfs-17mio-${randomUUID()}.bin`;
  const filePath = path.join(directory, filename);
  try {
    // Générer le fichier par blocs, puis comparer les empreintes en streaming.
    await pipeline(generateFile(), createWriteStream(filePath));
    const expectedDigest = await sha256(createReadStream(filePath));
    // Ouvrir le fichier à la première lecture, après validation du propriétaire.
    async function* readTemporaryFile() {
      yield* createReadStream(filePath);
    }
    const fileId = await storeFile(readTemporaryFile(), {
      filename,
      ownerId: owner._id,
      mimeType: MIME_TYPE,
    });
    console.log(`Fichier conservé dans MongoDB : ${filename} (_id : ${fileId}).`);

    const file = await getFileMetadata(fileId);
    assert.ok(file, 'Document absent de fs.files.');
    assert.ok(file._id.equals(fileId));
    assert.equal(file.filename, filename);
    assert.equal(file.length, FILE_SIZE);
    assert.equal(file.chunkSize, CHUNK_SIZE);
    assert.ok(file.uploadDate instanceof Date);
    assert.ok(file.metadata.ownerId.equals(owner._id));
    assert.equal(file.metadata.mimeType, MIME_TYPE);
    assert.equal(file.metadata.visibility, 'private');

    // Compter uniquement les morceaux dont files_id référence ce document.
    const chunks = mongoose.connection.db.collection('fs.chunks');
    const count = await chunks.countDocuments({ files_id: file._id });
    assert.equal(count, Math.ceil(file.length / file.chunkSize));
    assert.equal(await sha256(openFileStream(fileId)), expectedDigest);

    console.log(`Test réussi : ${file.length} octets, ${count} morceaux liés par files_id, SHA-256 identique.`);
  } finally {
    await rm(filePath, { force: true });
    await rmdir(directory);
  }
}

testGridFS()
  .catch((error) => {
    console.error(`Échec du test GridFS : ${error.message}`);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
