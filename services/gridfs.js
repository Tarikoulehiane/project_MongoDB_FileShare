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

async function storeFile(readable, { filename, ownerId, mimeType, visibility = 'private' }) {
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

  const upload = bucket.openUploadStream(filename, {
    metadata: { ownerId: owner, mimeType, visibility },
  });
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

function openFileStream(fileId) {
  return getBucket().openDownloadStream(toObjectId(fileId));
}

module.exports = { storeFile, getFileMetadata, openFileStream };
