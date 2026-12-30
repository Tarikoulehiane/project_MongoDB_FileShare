const path = require('node:path');
require('dotenv').config({ path: path.join(__dirname, '.env'), quiet: true });

const app = require('./app');
const connectDB = require('./config/db');
const getJwtSecret = require('./config/jwt');
const getAppOrigin = require('./config/app-url');
const User = require('./models/User');
const Report = require('./models/Report');
const maxUploadBytes = require('./config/upload');
const { ensureFileIndexes, initializeDownloadCounts } = require('./services/gridfs');

const port = Number(process.env.PORT || 3000);
const production = process.env.NODE_ENV === 'production';
const host = production ? '0.0.0.0' : '127.0.0.1';

async function startServer() {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT doit être un entier compris entre 1 et 65535.');
  }

  getJwtSecret();
  maxUploadBytes();
  if (production) getAppOrigin();
  // Attendre MongoDB et l’index unique avant d’accepter des inscriptions.
  await connectDB();
  await User.init();
  await Report.init();
  await ensureFileIndexes();
  await initializeDownloadCounts();
  app.listen(port, host, (error) => {
    if (error) {
      console.error(`Impossible de démarrer Express sur le port ${port} : ${error.code}.`);
      process.exit(1);
    }
    console.log(`Serveur FileShare à l’écoute sur http://${host}:${port}.`);
  });
}

startServer().catch(async (error) => {
  console.error(`Démarrage de FileShare annulé : ${error.message}`);
  process.exitCode = 1;
  await User.db.close();
});
