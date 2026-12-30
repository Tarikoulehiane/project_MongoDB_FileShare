const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const path = require('node:path');
const mongoose = require('mongoose');
const connectDB = require('../config/db');

require('dotenv').config({ path: path.join(__dirname, '../.env'), quiet: true });

const fileId = new mongoose.Types.ObjectId('6b34e67b2354a2e285f670bd');

async function verifyGridFS() {
  const [originalDigest] = process.argv.slice(2);
  if (originalDigest !== undefined && !/^[a-f0-9]{64}$/i.test(originalDigest)) {
    throw new Error('L’empreinte originale doit contenir 64 caractères hexadécimaux.');
  }

  await connectDB();
  const { db } = mongoose.connection;
  assert.equal(db.databaseName, 'fileshare');

  // Ne charger aucun modèle Mongoose et n’utiliser que des opérations de lecture.
  const bucket = new mongoose.mongo.GridFSBucket(db, { bucketName: 'fs' });
  const file = await bucket.find({ _id: fileId }).next();
  assert.ok(file, `Fichier ${fileId} absent de fileshare.fs.files.`);

  console.log(`Fichier : ${file.filename}`);
  console.log(`Identifiant : ${fileId}`);
  console.log(`Taille déclarée : ${file.length} octets`);
  console.log(`Taille des chunks : ${file.chunkSize} octets (${file.chunkSize / 1024} Kio)`);

  // Vérifier une suite sans trou ni doublon, sans charger les données des chunks.
  const chunks = db.collection('fs.chunks')
    .find({ files_id: fileId }, { projection: { _id: 0, n: 1 } })
    .sort({ n: 1 });
  let count = 0;
  for await (const chunk of chunks) {
    assert.equal(chunk.n, count, `Ordre invalide : chunk n=${count} attendu.`);
    count += 1;
  }
  const expectedCount = Math.ceil(file.length / file.chunkSize);
  console.log(`Chunks associés par files_id : ${count} (attendus : ${expectedCount})`);
  assert.equal(count, expectedCount, 'Le nombre de chunks ne correspond pas à la taille déclarée.');
  console.log(count ? `Ordre vérifié : n=0 à n=${count - 1}, sans trou ni doublon.` : 'Ordre vérifié : aucun chunk.');

  // Calculer l’empreinte et compter les octets sans écrire de fichier.
  const hash = createHash('sha256');
  let bytesRead = 0;
  for await (const buffer of bucket.openDownloadStream(fileId)) {
    bytesRead += buffer.length;
    hash.update(buffer);
  }
  assert.equal(bytesRead, file.length, 'La taille lue ne correspond pas à la taille déclarée.');
  const digest = hash.digest('hex');
  console.log(`Taille récupérée : ${bytesRead} octets (conforme)`);
  console.log(`SHA-256 : ${digest}`);

  if (originalDigest === undefined) {
    console.log('Comparaison non effectuée : aucune empreinte originale fournie.');
  } else {
    assert.equal(digest, originalDigest.toLowerCase(), 'Le SHA-256 diffère de l’empreinte originale.');
    console.log('SHA-256 identique à l’empreinte originale.');
  }
}

verifyGridFS()
  .finally(() => mongoose.disconnect())
  .catch((error) => {
    console.error(`Échec de la vérification GridFS : ${error.message}`);
    process.exitCode = 1;
  });
