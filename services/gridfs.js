const { pipeline } = require('node:stream/promises');
const mongoose = require('mongoose');
const User = require('../models/User');

function getBucket() {
  const { db } = mongoose.connection;
  if (mongoose.connection.readyState !== 1 || db?.databaseName !== 'fileshare') {
    throw new Error('Une connexion à la base fileshare est nécessaire pour utiliser GridFS.');
  }

  // Sans chunkSizeBytes, le driver applique sa taille par défaut de 255 Kio.
  return new mongoose.mongo.GridFSBucket(db, { bucketName: 'fs' });
}

function toObjectId(id) {
  if (!mongoose.isObjectIdOrHexString(id)) {
    throw new Error('Identifiant MongoDB invalide.');
  }
  return new mongoose.Types.ObjectId(id);
}

async function storeFile(readable, { filename, ownerId, mimeType, visibility = 'private', fileId }) {
  const bucket = getBucket();
  const owner = toObjectId(ownerId);
  if (typeof filename !== 'string' || !filename.trim()) {
    throw new Error('Le nom de fichier est obligatoire.');
  }
  if (typeof mimeType !== 'string' || !mimeType.trim()) {
    throw new Error('Le type MIME est obligatoire.');
  }
  if (visibility !== 'public' && visibility !== 'private') {
    throw new Error('La visibilité doit être public ou private.');
  }
  if (!(await User.exists({ _id: owner }))) {
    throw new Error('Le propriétaire du fichier est introuvable dans fileshare.users.');
  }

  const options = {
    metadata: { ownerId: owner, mimeType, visibility, downloadCount: 0 },
  };
  const upload = fileId
    ? bucket.openUploadStreamWithId(toObjectId(fileId), filename, options)
    : bucket.openUploadStream(filename, options);
  try {
    await pipeline(readable, upload);
  } catch (error) {
    // Tenter de retirer les morceaux partiels sans masquer l’erreur initiale.
    await upload.abort().catch(() => {});
    throw error;
  }
  return upload.id;
}

async function getFileMetadata(fileId) {
  return getBucket().find({ _id: toObjectId(fileId) }).next();
}

function getPublicFileMetadata(fileId) {
  return getBucket().find({
    _id: toObjectId(fileId),
    'metadata.visibility': 'public',
  }).next();
}

function openFileStream(fileId) {
  return getBucket().openDownloadStream(toObjectId(fileId));
}

function listFiles(user, scope) {
  const sort = { uploadDate: -1, _id: -1 };
  if (user.role === 'admin') {
    // Joindre uniquement les champs d’identité nécessaires à la supervision.
    return filesCollection().aggregate([
      { $sort: sort },
      { $lookup: {
        from: 'users',
        localField: 'metadata.ownerId',
        foreignField: '_id',
        pipeline: [{ $project: { _id: 0, nom: 1, email: 1 } }],
        as: 'owner',
      } },
      { $set: { owner: { $ifNull: [{ $first: '$owner' }, null] } } },
    ]).toArray();
  }
  if (scope === 'own') {
    return getBucket().find({ 'metadata.ownerId': user._id }, { sort }).toArray();
  }
  if (scope === 'public') {
    return getBucket().find({
      'metadata.visibility': 'public',
      'metadata.ownerId': { $type: 'objectId', $ne: user._id },
    }, { sort }).toArray();
  }
  // Chaque branche du filtre dispose de son propre index MongoDB.
  const filter = {
    $or: [{ 'metadata.ownerId': user._id }, { 'metadata.visibility': 'public' }],
  };
  return getBucket().find(filter, { sort }).toArray();
}

function filesCollection() {
  // Réutiliser la même vérification de connexion que pour les streams.
  getBucket();
  return mongoose.connection.db.collection('fs.files');
}

function setVisibility(fileId, visibility) {
  return filesCollection().findOneAndUpdate(
    { _id: toObjectId(fileId) },
    { $set: { 'metadata.visibility': visibility } },
    { returnDocument: 'after' }
  );
}

function renameFile(fileId, ownerId, filename) {
  // Le filtre d’écriture confirme le propriétaire ; seul le nom change.
  return filesCollection().findOneAndUpdate(
    { _id: toObjectId(fileId), 'metadata.ownerId': toObjectId(ownerId) },
    { $set: { filename } },
    { returnDocument: 'after' }
  );
}

async function deleteFile(fileId) {
  const id = toObjectId(fileId);
  try {
    await getBucket().delete(id);
    return true;
  } catch (error) {
    // Le driver ne fournit pas de code dédié si une autre requête a déjà supprimé le fichier.
    if (error instanceof mongoose.mongo.MongoRuntimeError && error.message === `File not found for id ${id}`) {
      return false;
    }
    throw error;
  }
}

function ensureFileIndexes() {
  return filesCollection().createIndexes([
    { key: { 'metadata.ownerId': 1 }, name: 'metadata.ownerId_1' },
    { key: { 'metadata.visibility': 1 }, name: 'metadata.visibility_1' },
  ]);
}

function initializeDownloadCounts() {
  return filesCollection().updateMany(
    { 'metadata.downloadCount': { $exists: false } },
    { $set: { 'metadata.downloadCount': 0 } }
  );
}

function incrementDownloadCount(fileId) {
  return filesCollection().updateOne(
    { _id: toObjectId(fileId) },
    { $inc: { 'metadata.downloadCount': 1 } }
  );
}

module.exports = {
  storeFile, getFileMetadata, getPublicFileMetadata, openFileStream,
  listFiles, setVisibility, renameFile, deleteFile, ensureFileIndexes,
  initializeDownloadCounts, incrementDownloadCount,
};
