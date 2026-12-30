const { pipeline } = require('node:stream/promises');
const { openFileStream, incrementDownloadCount } = require('../services/gridfs');

// Commun aux téléchargements publics et authentifiés, après contrôle d’accès.
async function sendFile(file, req, res) {
  res.attachment(file.filename);
  res.set({
    'Content-Type': 'application/octet-stream',
    'Content-Length': String(file.length),
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  if (req.method === 'HEAD') return res.end();
  try {
    await pipeline(openFileStream(file._id), res);
  } catch (error) {
    // Une annulation côté client ferme le flux et la réponse HTTP.
    if (error.code !== 'ERR_STREAM_PREMATURE_CLOSE' || !res.destroyed) throw error;
    return;
  }
  // Le flux HTTP est terminé ; ne jamais compter avant sa réussite.
  try {
    await incrementDownloadCount(file._id);
  } catch (error) {
    console.error('Impossible de comptabiliser le téléchargement GridFS :', error.name);
  }
}

module.exports = sendFile;
