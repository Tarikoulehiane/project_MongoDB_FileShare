const express = require('express');
const mongoose = require('mongoose');
const Report = require('../models/Report');
const { authenticate, requireRole } = require('../middleware/auth');
const { getFileMetadata } = require('../services/gridfs');
const { listReports, resolveFileReports } = require('../services/reports');

const router = express.Router();
const json = express.json({ limit: '16kb' });
router.use(authenticate);

router.post('/', requireRole('user'), json, async (req, res) => {
  const { fileId, reason } = req.body || {};
  if (!mongoose.isObjectIdOrHexString(fileId) || !Report.schema.path('reason').enumValues.includes(reason) ||
      Object.keys(req.body || {}).length !== 2) {
    return res.status(400).json({ message: 'Identifiant ou motif de signalement invalide.' });
  }

  const file = await getFileMetadata(fileId);
  if (file?.metadata?.visibility !== 'public') {
    return res.status(404).json({ message: 'Fichier public introuvable.' });
  }
  if (file.metadata.ownerId?.equals?.(req.user._id)) {
    return res.status(403).json({ message: 'Vous ne pouvez pas signaler votre propre fichier.' });
  }

  try {
    const report = await Report.create({ fileId: file._id, reporterId: req.user._id, reason });
    // Une suppression simultanée ne doit pas laisser un signalement en attente.
    if (!(await getFileMetadata(file._id))) {
      await resolveFileReports(file._id);
      return res.status(404).json({ message: 'Le fichier a été supprimé entre-temps.' });
    }
    res.status(201).json(report);
  } catch (error) {
    if (error.code === 11000) {
      return res.status(409).json({ message: 'Vous avez déjà signalé ce fichier.' });
    }
    throw error;
  }
});

router.get('/', requireRole('admin'), async (req, res) => {
  res.set('Cache-Control', 'no-store').json(await listReports());
});

router.patch('/:id/status', requireRole('admin'), json, async (req, res) => {
  const { status } = req.body || {};
  if (!mongoose.isObjectIdOrHexString(req.params.id) ||
      !['dismissed', 'resolved'].includes(status) || Object.keys(req.body || {}).length !== 1) {
    return res.status(400).json({ message: 'Identifiant ou statut de signalement invalide.' });
  }
  const report = await Report.findOneAndUpdate(
    { _id: req.params.id, status: 'pending' },
    { $set: { status, resolvedAt: new Date() } },
    { returnDocument: 'after' }
  );
  if (!report) {
    if (await Report.exists({ _id: req.params.id })) {
      return res.status(409).json({ message: 'Ce signalement a déjà été traité.' });
    }
    return res.status(404).json({ message: 'Signalement introuvable.' });
  }
  res.json(report);
});

module.exports = router;
