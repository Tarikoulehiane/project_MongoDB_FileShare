const mongoose = require('mongoose');

async function connectDB() {
  const { MONGODB_USER, MONGODB_PASSWORD, MONGODB_AUTH_SOURCE } = process.env;

  if (!MONGODB_USER || !MONGODB_PASSWORD || !MONGODB_AUTH_SOURCE) {
    throw new Error(
      'Renseignez MONGODB_USER, MONGODB_PASSWORD et MONGODB_AUTH_SOURCE dans .env.'
    );
  }

  // La base d’authentification peut différer de la base utilisée par FileShare.
  try {
    await mongoose.connect('mongodb://localhost:27017/fileshare', {
      user: MONGODB_USER,
      pass: MONGODB_PASSWORD,
      authSource: MONGODB_AUTH_SOURCE,
      family: 4,
      serverSelectionTimeoutMS: 5000,
    });
  } catch (error) {
    // Ne pas afficher l’URI ni les identifiants dans les journaux.
    if (error.code === 18 || error.codeName === 'AuthenticationFailed') {
      throw new Error('Authentification MongoDB refusée. Vérifiez le compte, le mot de passe et la base d’authentification.');
    }
    throw new Error('Connexion à MongoDB impossible. Vérifiez le serveur local et les paramètres dans .env.');
  }

  console.log('Connexion MongoDB réussie : fileshare.');
}

module.exports = connectDB;
