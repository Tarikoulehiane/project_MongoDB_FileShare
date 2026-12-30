const connectDB = require('./db');
const getJwtSecret = require('./jwt');
const getAppOrigin = require('./app-url');
const maxUploadBytes = require('./upload');
const User = require('../models/User');
const Report = require('../models/Report');
const { ensureFileIndexes, initializeDownloadCounts } = require('../services/gridfs');
const { ensureUploadIndexes } = require('../services/uploads');
const { StartupError } = require('./diagnostics');
const { isVercel } = require('./runtime');

const completedOrPending = new Map();

function once(stage, work) {
  let pending = completedOrPending.get(stage);
  if (!pending) {
    pending = Promise.resolve().then(work).catch((error) => {
      completedOrPending.delete(stage);
      throw error instanceof StartupError ? error : new StartupError(stage, error);
    });
    completedOrPending.set(stage, pending);
  }
  return pending;
}

async function initialize(scope = 'all') {
  // Les invocations concurrentes partagent le pool et chaque étape d’indexation.
  await once('env.JWT_SECRET', getJwtSecret);
  if (scope === 'all') {
    await once('env.MAX_UPLOAD_MIB', maxUploadBytes);
    if (process.env.NODE_ENV === 'production' || isVercel()) {
      await once('env.APP_URL', getAppOrigin);
    }
  }
  await once('mongodb.connect', connectDB);
  const atlas = Boolean(process.env.MONGODB_URI?.trim());
  await once('mongodb.users.indexes', () => atlas ? User.createIndexes() : User.init());
  // Inscription, connexion et profil ne dépendent pas du staging ou de GridFS.
  if (scope === 'auth') return;
  await Promise.all([
    once('mongodb.reports.indexes', () => atlas ? Report.createIndexes() : Report.init()),
    once('mongodb.gridfs.indexes', ensureFileIndexes),
    once('mongodb.uploads.indexes', ensureUploadIndexes),
  ]);
  await once('mongodb.gridfs.download_counts', initializeDownloadCounts);
}

module.exports = initialize;
