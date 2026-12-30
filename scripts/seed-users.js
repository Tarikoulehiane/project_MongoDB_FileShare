const path = require('node:path');
const bcrypt = require('bcrypt');
const mongoose = require('mongoose');
const connectDB = require('../config/db');
const User = require('../models/User');

require('dotenv').config({ path: path.join(__dirname, '../.env'), quiet: true });

const accounts = [
  { nom: 'Administrateur de test', email: 'admin@fileshare.test', role: 'admin', passwordKey: 'SEED_ADMIN_PASSWORD' },
  { nom: 'Utilisateur de test', email: 'user@fileshare.test', role: 'user', passwordKey: 'SEED_USER_PASSWORD' },
];

async function seedUsers() {
  if (process.env.NODE_ENV === 'production' || process.env.MONGODB_URI?.trim()) {
    throw new Error('Le peuplement de comptes de démonstration est réservé à MongoDB local hors production.');
  }
  for (const { passwordKey } of accounts) {
    const password = process.env[passwordKey];
    // bcrypt ignore les octets au-delà de 72 : refuser plutôt que tronquer.
    if (!password || Buffer.byteLength(password, 'utf8') > 72) {
      throw new Error(`Renseignez ${passwordKey} dans .env (entre 1 et 72 octets UTF-8).`);
    }
  }

  await connectDB();
  // Attendre la création de l’index unique avant toute insertion.
  await User.init();

  for (const { nom, email, role, passwordKey } of accounts) {
    let created = false;
    if (!(await User.exists({ email }))) {
      const passwordHash = await bcrypt.hash(process.env[passwordKey], 12);
      try {
        await User.create({ nom, email, role, passwordHash });
        created = true;
      } catch (error) {
        // Une autre exécution peut avoir inséré le même compte entre-temps.
        if (error.code !== 11000 || error.keyPattern?.email !== 1) throw error;
      }
    }

    // Relire uniquement les champs nécessaires, sans exposer le hachage.
    const account = await User.findOne({ email }).select('role').lean();
    if (!account || account.role !== role) {
      throw new Error(`Compte ${email} introuvable ou rôle différent de ${role} ; aucune correction automatique.`);
    }
    console.log(`${email} : ${created ? 'créé' : 'déjà présent, conservé'} (rôle ${role}) dans fileshare.users.`);
  }
}

async function main() {
  try {
    await seedUsers();
  } catch (error) {
    if (error.code === 11000 || error.code === 85 || error.code === 86) {
      console.error('Peuplement interrompu : vérifiez les doublons ou les index existants de fileshare.users.');
    } else if (error instanceof mongoose.Error.ValidationError || error.name === 'MongoServerError') {
      console.error('Peuplement interrompu : vérifiez la validation et les droits sur fileshare.users.');
    } else {
      console.error(`Peuplement interrompu : ${error.message}`);
    }
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}

main();
