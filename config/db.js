const mongoose = require('mongoose');

const databaseName = 'fileshare';

async function connectDB() {
  const { MONGODB_USER, MONGODB_PASSWORD, MONGODB_AUTH_SOURCE } = process.env;
  const atlasUri = process.env.MONGODB_URI?.trim();

  if (!atlasUri && (process.env.NODE_ENV === 'production' || process.env.VERCEL === '1')) {
    throw new Error('MONGODB_URI est obligatoire en production.');
  }
  if (atlasUri && !atlasUri.startsWith('mongodb+srv://')) {
    throw new Error('MONGODB_URI doit commencer par mongodb+srv://.');
  }
  if (!atlasUri && (!MONGODB_USER || !MONGODB_PASSWORD || !MONGODB_AUTH_SOURCE)) {
    throw new Error(
      'Renseignez MONGODB_USER, MONGODB_PASSWORD et MONGODB_AUTH_SOURCE dans .env.'
    );
  }

  // La base cible est imposée, indépendamment du chemin de l’URI et de la base d’authentification.
  const uri = atlasUri || `mongodb://localhost:27017/${databaseName}`;
  const options = { dbName: databaseName, serverSelectionTimeoutMS: atlasUri ? 10000 : 5000 };
  if (process.env.VERCEL === '1') options.maxPoolSize = 10;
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
    // Ne pas afficher l’URI ni les identifiants dans les journaux.
    if (error.code === 18 || error.codeName === 'AuthenticationFailed') {
      throw new Error('Authentification MongoDB refusée. Vérifiez le compte, le mot de passe et la base d’authentification.');
    }
    throw new Error(atlasUri
      ? 'Connexion à MongoDB Atlas impossible. Vérifiez la configuration, le DNS et les accès réseau.'
      : 'Connexion à MongoDB impossible. Vérifiez le serveur local et les paramètres dans .env.');
  }

  console.log(`Connexion MongoDB réussie : ${databaseName}.`);
}

module.exports = connectDB;
