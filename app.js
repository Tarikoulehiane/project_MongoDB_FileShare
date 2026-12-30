const express = require('express');
const path = require('node:path');
const { timingSafeEqual } = require('node:crypto');
const authRouter = require('./routes/auth');
const filesRouter = require('./routes/files');
const reportsRouter = require('./routes/reports');
const shareRouter = require('./routes/share');
const uploadsRouter = require('./routes/uploads');
const initialize = require('./config/initialize');
const { sweepUploads } = require('./services/uploads');

const app = express();

if (process.env.VERCEL === '1') {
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
  app.use(['/api', '/share'], async (req, res, next) => {
    await initialize();
    next();
  });
}
app.use('/api/auth', express.json({ limit: '16kb' }), authRouter);
app.use('/api/files', filesRouter);
app.use('/api/uploads', uploadsRouter);
app.use('/api/reports', reportsRouter);
app.use('/share', shareRouter);
app.use(express.static(path.join(__dirname, 'public')));

// Ne jamais renvoyer les erreurs internes ni les données de la requête.
app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  if (error.type === 'entity.parse.failed') {
    return res.status(400).json({ message: 'Corps JSON invalide.' });
  }
  if (error.type === 'entity.too.large') {
    return res.status(413).json({ message: 'Corps de la requête trop volumineux.' });
  }
  console.error('Erreur interne de FileShare :', error.name);
  return res.status(500).json({ message: 'Erreur interne du serveur.' });
});

module.exports = app;
