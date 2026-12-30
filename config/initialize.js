const connectDB = require('./db');
const getJwtSecret = require('./jwt');
const getAppOrigin = require('./app-url');
const maxUploadBytes = require('./upload');
const User = require('../models/User');
const Report = require('../models/Report');
const { ensureFileIndexes, initializeDownloadCounts } = require('../services/gridfs');
const { ensureUploadIndexes } = require('../services/uploads');

let pending;

function initialize() {
  // Les invocations concurrentes d’une même instance partagent la connexion.
  pending ??= (async () => {
    getJwtSecret();
    maxUploadBytes();
    if (process.env.NODE_ENV === 'production' || process.env.VERCEL === '1') getAppOrigin();
    await connectDB();
    await Promise.all([User.init(), Report.init(), ensureFileIndexes(), ensureUploadIndexes()]);
    await initializeDownloadCounts();
  })().catch((error) => {
    pending = undefined;
    throw error;
  });
  return pending;
}

module.exports = initialize;
