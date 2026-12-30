const express = require('express');
const mongoose = require('mongoose');
const multer = require('multer');
const { authenticate, requireRole } = require('../middleware/auth');
const maxUploadBytes = require('../config/upload');
const uploads = require('../services/uploads');
const withShareUrl = require('./file-response');

const router = express.Router();
const parsePart = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: uploads.chunkSize + 1, files: 1, fields: 0 },
}).single('chunk');
router.use(authenticate, requireRole('user'));

router.param('id', (req, res, next, id) => {
  if (!mongoose.isObjectIdOrHexString(id)) return res.status(400).json({ message: 'Identifiant d’import invalide.' });
  req.uploadId = new mongoose.Types.ObjectId(id);
  next();
});

router.post('/', express.json({ limit: '4kb' }), async (req, res) => {
  const { filename, mimeType, size, visibility = 'private' } = req.body || {};
  if (!Number.isSafeInteger(size) || size < 0 ||
      typeof filename !== 'string' || !filename.trim() || filename.length > 255 || /[\p{Cc}\/\\]/u.test(filename) ||
      typeof mimeType !== 'string' || !mimeType.trim() || mimeType.length > 127 || /\p{Cc}/u.test(mimeType) ||
      !['private', 'public'].includes(visibility)) {
    return res.status(400).json({ message: 'Métadonnées d’import invalides.' });
  }
  if (size > Math.min(maxUploadBytes(), 100 * 1024 * 1024)) {
    return res.status(413).json({ message: 'Taille maximale de fichier dépassée.' });
  }
  const id = await uploads.createUpload({ filename, mimeType, size, visibility, ownerId: req.user._id });
  res.status(201).json({ id, chunkSize: uploads.chunkSize });
});

router.put('/:id/chunks/:index', (req, res, next) => {
  if (!req.is('multipart/form-data')) return res.status(415).json({ message: 'Format multipart/form-data requis.' });
  parsePart(req, res, next);
}, async (req, res) => {
  const index = Number(req.params.index);
  const hash = req.get('X-Chunk-SHA256') || '';
  if (!/^\d+$/.test(req.params.index) || !Number.isSafeInteger(index) || !/^[a-f0-9]{64}$/.test(hash) || !req.file) {
    return res.status(400).json({ message: 'Morceau, ordre ou empreinte invalide.' });
  }
  await uploads.addPart(req.uploadId, req.user._id, index, req.file.buffer, hash);
  res.sendStatus(204);
});

router.post('/:id/complete', async (req, res) => {
  const { file, created } = await uploads.finalizeUpload(req.uploadId, req.user._id);
  if (!file) return res.status(404).json({ message: 'Fichier introuvable.' });
  res.status(created ? 201 : 200).json(withShareUrl(file));
});

router.delete('/:id', async (req, res) => {
  await uploads.cancelUpload(req.uploadId, req.user._id);
  res.sendStatus(204);
});

router.use((error, req, res, next) => {
  if (error.uploadStatus) return res.status(error.uploadStatus).json({ message: error.message });
  if (error instanceof multer.MulterError) {
    return res.status(error.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({ message: 'Morceau multipart invalide ou trop volumineux.' });
  }
  next(error);
});

module.exports = router;
