const express = require('express');
const mongoose = require('mongoose');
const { getPublicFileMetadata } = require('../services/gridfs');
const sendFile = require('./send-file');

const router = express.Router();

router.get('/:id', async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  const { id } = req.params;
  if (!mongoose.isObjectIdOrHexString(id)) {
    return res.status(400).json({ message: 'Identifiant de fichier invalide.' });
  }
  // Relire la visibilité à chaque requête : le lien ne constitue pas une autorisation.
  const file = await getPublicFileMetadata(id);
  if (!file) return res.status(404).json({ message: 'Fichier introuvable.' });

  await sendFile(file, req, res);
});

module.exports = router;
