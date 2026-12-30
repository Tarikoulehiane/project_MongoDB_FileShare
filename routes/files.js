const { createReadStream } = require('node:fs');
const { rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const express = require('express');
const mongoose = require('mongoose');
const multer = require('multer');
const maxUploadBytes = require('../config/upload');
const { authenticate } = require('../middleware/auth');
const gridfs = require('../services/gridfs');
const sendFile = require('./send-file');

const router = express.Router();
router.use(authenticate);

function parseUpload(req, res, next) {
  if (!req.is('multipart/form-data')) {
    return res.status(415).json({ message: 'Format multipart/form-data requis.' });
  }
  const upload = multer({
    dest: tmpdir(),
    limits: { fileSize: maxUploadBytes() + 1, files: 1, fields: 1, fieldSize: 32 },
  });
  upload.single('file')(req, res, (error) => {
    if (error instanceof multer.MulterError) {
      const tooLarge = error.code === 'LIMIT_FILE_SIZE';
      return res.status(tooLarge ? 413 : 400).json({
        message: tooLarge ? 'Taille maximale de fichier dépassée.' : 'Champs multipart invalides.',
      });
    }
    if (error && /^(Multipart:|Unexpected end of form|Malformed part header)/.test(error.message)) {
      return res.status(400).json({ message: 'Requête multipart invalide.' });
    }
    next(error);
  });
}

function isVisibility(value) {
  return value === 'public' || value === 'private';
}

function canManage(file, user) {
  return user.role === 'admin' || file.metadata?.ownerId?.equals?.(user._id) === true;
}

function withShareUrl(file) {
  // Une URL relative reste valable sur l’origine qui sert l’API.
  return file?.metadata?.visibility === 'public'
    ? { ...file, shareUrl: `/share/${file._id}` }
    : file;
}

router.post('/', parseUpload, async (req, res) => {
  const file = req.file;
  if (!file) return res.status(400).json({ message: 'Le champ fichier file est obligatoire.' });

  try {
    const visibility = req.body.visibility ?? 'private';
    if (!isVisibility(visibility) || Object.keys(req.body).some((field) => field !== 'visibility')) {
      return res.status(400).json({ message: 'Seule la visibilité public ou private peut être fournie.' });
    }
    if (!file.originalname.trim() || /[\u0000-\u001f\u007f]/.test(file.originalname)) {
      return res.status(400).json({ message: 'Nom de fichier invalide.' });
    }
    // Créer le flux seulement quand GridFS est prêt à lire le fichier temporaire.
    async function* readTemporaryFile() {
      yield* createReadStream(file.path);
    }
    const id = await gridfs.storeFile(readTemporaryFile(), {
      filename: file.originalname,
      mimeType: file.mimetype,
      ownerId: req.user._id,
      visibility,
    });
    return res.status(201).json(withShareUrl(await gridfs.getFileMetadata(id)));
  } finally {
    // Multer nettoie ses propres erreurs de parsing ; ici on couvre les étapes suivantes.
    await rm(file.path, { force: true });
  }
});

router.get('/', async (req, res) => {
  res.json((await gridfs.listFiles(req.user)).map(withShareUrl));
});

router.param('id', async (req, res, next, id) => {
  if (!mongoose.isObjectIdOrHexString(id)) {
    return res.status(400).json({ message: 'Identifiant de fichier invalide.' });
  }
  const file = await gridfs.getFileMetadata(id);
  if (!file) return res.status(404).json({ message: 'Fichier introuvable.' });
  req.gridfsFile = file;
  next();
});

router.get('/:id/download', async (req, res) => {
  const file = req.gridfsFile;
  if (file.metadata?.visibility !== 'public' && !canManage(file, req.user)) {
    return res.status(403).json({ message: 'Accès au fichier interdit.' });
  }
  await sendFile(file, res);
});

function requireManager(req, res, next) {
  if (!canManage(req.gridfsFile, req.user)) {
    return res.status(403).json({ message: 'Seuls le propriétaire et les administrateurs peuvent gérer ce fichier.' });
  }
  next();
}

router.patch('/:id/visibility', requireManager, express.json({ limit: '16kb' }), async (req, res) => {
  const { visibility } = req.body || {};
  if (!isVisibility(visibility) || Object.keys(req.body).length !== 1) {
    return res.status(400).json({ message: 'Seule la visibilité public ou private doit être fournie.' });
  }
  const file = await gridfs.setVisibility(req.gridfsFile._id, visibility);
  if (!file) return res.status(404).json({ message: 'Fichier introuvable.' });
  res.json(withShareUrl(file));
});

router.delete('/:id', requireManager, async (req, res) => {
  if (!(await gridfs.deleteFile(req.gridfsFile._id))) {
    return res.status(404).json({ message: 'Fichier introuvable.' });
  }
  res.status(204).end();
});

module.exports = router;
