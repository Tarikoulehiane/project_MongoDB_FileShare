const { createHash } = require('node:crypto');
const mongoose = require('mongoose');
const gridfs = require('./gridfs');

const chunkSize = 3 * 1024 * 1024;
const lifetime = 60 * 60 * 1000;
const leaseTime = 10 * 60 * 1000;

function collections() {
  const { db } = mongoose.connection;
  if (db?.databaseName !== 'fileshare') throw new Error('Connexion fileshare requise.');
  return { sessions: db.collection('upload_sessions'), parts: db.collection('upload_parts') };
}

function ensureUploadIndexes() {
  const { sessions, parts } = collections();
  return Promise.all([
    sessions.createIndexes([
      { key: { purgeAt: 1 }, expireAfterSeconds: 0 },
      { key: { state: 1, leaseUntil: 1 } },
    ]),
    parts.createIndexes([
      { key: { uploadId: 1, index: 1 }, unique: true },
      { key: { expiresAt: 1 }, expireAfterSeconds: 0 },
    ]),
  ]);
}

function failure(status, message) {
  return Object.assign(new Error(message), { uploadStatus: status });
}

function digest(data) {
  return createHash('sha256').update(data).digest('hex');
}

function expectedLength(session, index) {
  return Math.min(chunkSize, session.size - index * chunkSize);
}

async function cleanInterruptedUploads(sessions, parts) {
  // Le TTL efface les données de staging. Les finalisations interrompues sont
  // reprises ici après expiration de leur bail, sans exécuter deux assemblages.
  const expired = sessions.find({
    state: { $in: ['finalizing', 'recovering'] }, leaseUntil: { $lte: new Date() },
  }).limit(5);
  for await (const session of expired) {
    const locked = await sessions.findOneAndUpdate(
      { _id: session._id, state: session.state, leaseUntil: session.leaseUntil },
      { $set: { state: 'recovering', leaseUntil: new Date(Date.now() + leaseTime) } }
    );
    if (!locked) continue;
    const file = await gridfs.getFileMetadata(session._id);
    if (!file) await gridfs.deleteFile(session._id);
    await parts.deleteMany({ uploadId: session._id });
    await sessions.updateOne({ _id: session._id, state: 'recovering' }, {
      $set: { state: file ? 'done' : 'failed', purgeAt: new Date(Date.now() + lifetime) },
      $unset: { leaseUntil: '' },
    });
  }
}

async function createUpload(metadata) {
  const { sessions, parts } = collections();
  await cleanInterruptedUploads(sessions, parts);
  const expiresAt = new Date(Date.now() + lifetime);
  const { insertedId } = await sessions.insertOne({
    ...metadata, state: 'open', expiresAt, purgeAt: expiresAt,
    count: Math.ceil(metadata.size / chunkSize),
  });
  return insertedId;
}

function sweepUploads() {
  const { sessions, parts } = collections();
  return cleanInterruptedUploads(sessions, parts);
}

async function ownedSession(sessions, uploadId, ownerId) {
  const session = await sessions.findOne({ _id: uploadId, ownerId });
  if (!session) throw failure(404, 'Import introuvable.');
  return session;
}

async function addPart(uploadId, ownerId, index, bytes, hash) {
  const { sessions, parts } = collections();
  const session = await ownedSession(sessions, uploadId, ownerId);
  if (session.state !== 'open' || session.expiresAt <= new Date()) throw failure(409, 'Import fermé ou expiré.');
  if (index >= session.count || bytes.length !== expectedLength(session, index) || digest(bytes) !== hash) {
    throw failure(400, 'Taille ou empreinte du morceau incorrecte.');
  }
  if (index > 0 && !(await parts.findOne({ uploadId, index: index - 1 }, { projection: { _id: 1 } }))) {
    throw failure(409, 'Envoyez les morceaux dans l’ordre.');
  }

  const key = { uploadId, index };
  try {
    await parts.updateOne(key, {
      $setOnInsert: { bytes, hash, expiresAt: new Date(session.expiresAt.getTime() + leaseTime) },
    }, { upsert: true });
  } catch (error) {
    if (error.code !== 11000) throw error;
  }
  const current = await sessions.findOne({ _id: uploadId }, { projection: { state: 1 } });
  if (!current || ['cancelled', 'failed', 'done', 'recovering'].includes(current.state)) {
    await parts.deleteOne(key);
    throw failure(409, 'Import fermé.');
  }
  const stored = await parts.findOne(key, { projection: { hash: 1 } });
  if (stored?.hash !== hash) throw failure(409, 'Ce morceau a déjà été envoyé avec un contenu différent.');
}

async function* streamParts(parts, session) {
  const cursor = parts.find({ uploadId: session._id }, { promoteBuffers: true }).sort({ index: 1 }).batchSize(1);
  let index = 0;
  try {
    for await (const part of cursor) {
      if (part.index !== index || index >= session.count ||
          part.bytes.length !== expectedLength(session, index) || digest(part.bytes) !== part.hash) {
        throw failure(422, 'Les morceaux enregistrés ne sont pas intègres.');
      }
      index += 1;
      yield part.bytes;
    }
    if (index !== session.count) throw failure(422, 'Des morceaux sont manquants.');
  } finally {
    await cursor.close();
  }
}

async function finalizeUpload(uploadId, ownerId) {
  const { sessions, parts } = collections();
  const session = await ownedSession(sessions, uploadId, ownerId);
  if (session.state === 'done') {
    const file = await gridfs.getFileMetadata(uploadId);
    if (!file) throw failure(404, 'Fichier introuvable.');
    return { file, created: false };
  }
  if (session.state !== 'open' || session.expiresAt <= new Date()) throw failure(409, 'Import fermé ou expiré.');
  if (await parts.countDocuments({ uploadId }) !== session.count) throw failure(409, 'Import incomplet.');
  const locked = await sessions.findOneAndUpdate(
    { _id: uploadId, ownerId, state: 'open', expiresAt: { $gt: new Date() } },
    { $set: { state: 'finalizing', leaseUntil: new Date(Date.now() + leaseTime) }, $unset: { purgeAt: '' } }
  );
  if (!locked) throw failure(409, 'Cet import est déjà en cours de finalisation.');

  try {
    await gridfs.storeFile(streamParts(parts, session), { ...session, fileId: uploadId });
  } catch (error) {
    await gridfs.deleteFile(uploadId);
    await parts.deleteMany({ uploadId });
    await sessions.updateOne({ _id: uploadId }, {
      $set: { state: 'failed', purgeAt: new Date(Date.now() + lifetime) }, $unset: { leaseUntil: '' },
    });
    throw error;
  }
  await parts.deleteMany({ uploadId });
  await sessions.updateOne({ _id: uploadId }, {
    $set: { state: 'done', purgeAt: new Date(Date.now() + lifetime) }, $unset: { leaseUntil: '' },
  });
  return { file: await gridfs.getFileMetadata(uploadId), created: true };
}

async function cancelUpload(uploadId, ownerId) {
  const { sessions, parts } = collections();
  const session = await ownedSession(sessions, uploadId, ownerId);
  if (session.state === 'failed' || session.state === 'cancelled') return;
  const cancelled = await sessions.findOneAndUpdate(
    { _id: uploadId, ownerId, state: 'open' }, { $set: { state: 'cancelled' } }
  );
  if (!cancelled) throw failure(409, 'La finalisation ne peut pas être annulée.');
  await parts.deleteMany({ uploadId });
}

module.exports = { chunkSize, ensureUploadIndexes, sweepUploads, createUpload, addPart, finalizeUpload, cancelUpload };
