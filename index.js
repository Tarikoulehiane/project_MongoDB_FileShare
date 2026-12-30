const path = require('node:path');
require('dotenv').config({ path: path.join(__dirname, '.env'), quiet: true });

const express = require('express');
const connectDB = require('./config/db');

const app = express();
const port = Number(process.env.PORT || 3000);

async function startServer() {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT doit être un entier compris entre 1 et 65535.');
  }

  // Ouvrir le port HTTP uniquement après la connexion à MongoDB.
  await connectDB();
  app.listen(port, '127.0.0.1', (error) => {
    if (error) {
      console.error(`Impossible de démarrer Express sur le port ${port} : ${error.code}.`);
      process.exit(1);
    }
    console.log(`Serveur FileShare à l’écoute sur http://127.0.0.1:${port}.`);
  });
}

startServer().catch((error) => {
  console.error(`Démarrage de FileShare annulé : ${error.message}`);
  process.exitCode = 1;
});
