const express = require('express');
const mongoose = require('mongoose');
const path = require('node:path');
const { timingSafeEqual } = require('node:crypto');
const authRouter = require('./routes/auth');
const filesRouter = require('./routes/files');
const reportsRouter = require('./routes/reports');
const shareRouter = require('./routes/share');
const uploadsRouter = require('./routes/uploads');
const initialize = require('./config/initialize');
const { sweepUploads } = require('./services/uploads');
const { isVercel } = require('./config/runtime');
const { StartupError, logFailure } = require('./config/diagnostics');

const app = express();

if (isVercel()) {
  app.get('/api/cron/uploads', async (req, res) => {
    const secret = process.env.CRON_SECRET;
    const expected = Buffer.from(`Bearer ${secret || ''}`);
    const received = Buffer.from(req.get('Authorization') || '');
    if (!secret || received.length !== expected.length || !timingSafeEqual(received, expected)) {
      return res.sendStatus(401);
    }
    await initialize();
    await sweepUploads();
    res.set('Cache-Control', 'no-store').sendStatus(204);
  });
}
let managesRequestInitialization = isVercel() || process.env.NODE_ENV === 'production';
function prepare(scope) {
  return async (req, res, next) => {
    // Même si les variables système Vercel sont masquées, un processus froid
    // ne doit jamais entrer dans une route avant sa connexion et ses index.
    managesRequestInitialization ||= mongoose.connection.readyState !== 1;
    if (managesRequestInitialization) await initialize(scope);
    next();
  };
}
app.use('/api/auth', prepare('auth'));
app.use(['/api/files', '/api/uploads', '/api/reports', '/share'], prepare('all'));
app.use('/api/auth', express.json({ limit: '16kb' }), authRouter);
app.use('/api/files', filesRouter);
app.use('/api/uploads', uploadsRouter);
app.use('/api/reports', reportsRouter);
app.use('/share', shareRouter);
app.use(express.static(path.join(__dirname, 'public')));

// Ne jamais renvoyer les erreurs internes ni les données de la requête.
app.use((error, req, res, next) => {
  if (res.headersSent) {
    logFailure(error, { phase: 'response' });
    return next(new Error('Réponse interrompue.'));
  }
  if (error.type === 'entity.parse.failed') {
    return res.status(400).json({ message: 'Corps JSON invalide.' });
  }
  if (error.type === 'entity.too.large') {
    return res.status(413).json({ message: 'Corps de la requête trop volumineux.' });
  }
  logFailure(error, { phase: 'request' });
  if (error instanceof StartupError) {
    return res.status(503).json({ message: 'Service temporairement indisponible.' });
  }
  return res.status(500).json({ message: 'Erreur interne du serveur.' });
});

module.exports = app;
