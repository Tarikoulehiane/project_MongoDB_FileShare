const mongoose = require('mongoose');
const { StartupError } = require('./diagnostics');
const { isVercel } = require('./runtime');

const databaseName = 'fileshare';

async function connectDB() {
  const { MONGODB_USER, MONGODB_PASSWORD, MONGODB_AUTH_SOURCE } = process.env;
  const atlasUri = process.env.MONGODB_URI?.trim();

  if (!atlasUri && (process.env.NODE_ENV === 'production' || isVercel())) {
    throw new StartupError('env.MONGODB_URI.missing');
  }
  if (atlasUri && !atlasUri.startsWith('mongodb+srv://')) {
    throw new StartupError('env.MONGODB_URI.invalid_scheme');
  }
  if (!atlasUri && (!MONGODB_USER || !MONGODB_PASSWORD || !MONGODB_AUTH_SOURCE)) {
    throw new StartupError('env.mongodb_local.credentials_missing');
  }

  // La base cible est imposée, indépendamment du chemin de l’URI et de la base d’authentification.
  const uri = atlasUri || `mongodb://localhost:27017/${databaseName}`;
  const options = { dbName: databaseName, serverSelectionTimeoutMS: atlasUri ? 10000 : 5000 };
  if (isVercel()) options.maxPoolSize = 10;
  // En Atlas, créer explicitement les index du périmètre demandé, sans
  // construction implicite en arrière-plan ni promesse Model.init() figée.
  if (atlasUri) Object.assign(options, { autoCreate: false, autoIndex: false });
  if (!atlasUri) {
    Object.assign(options, {
      user: MONGODB_USER,
      pass: MONGODB_PASSWORD,
      authSource: MONGODB_AUTH_SOURCE,
      family: 4,
    });
  }
  try {
    await mongoose.connect(uri, options);
  } catch (error) {
    throw new StartupError(atlasUri ? 'mongodb.atlas.connect' : 'mongodb.local.connect', error);
  }

  console.log(`Connexion MongoDB réussie : ${databaseName}.`);
}

module.exports = connectDB;
