const express = require('express');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const getJwtSecret = require('../config/jwt');
const { authenticate } = require('../middleware/auth');

const router = express.Router();

function validPassword(password) {
  // bcrypt tronque au-delà de 72 octets : refuser ces entrées.
  return typeof password === 'string' && password.length > 0 &&
    Buffer.byteLength(password, 'utf8') <= 72;
}

function publicUser({ _id, nom, email, role, createdAt }) {
  return { _id, nom, email, role, createdAt };
}

router.post('/register', async (req, res) => {
  const { nom, email, password, role } = req.body || {};
  if (role !== undefined && role !== 'user') {
    return res.status(400).json({ message: 'L’inscription publique est réservée au rôle user.' });
  }
  if (typeof nom !== 'string' || typeof email !== 'string' || !validPassword(password)) {
    return res.status(400).json({ message: 'Nom, email et mot de passe valide requis (1 à 72 octets).' });
  }

  try {
    const passwordHash = await bcrypt.hash(password, 12);
    // L’index unique garantit l’unicité même avec des inscriptions simultanées.
    const user = await User.create({ nom, email, passwordHash, role: 'user' });
    return res.status(201).json(publicUser(user));
  } catch (error) {
    if (error.code === 11000 && error.keyPattern?.email === 1) {
      return res.status(409).json({ message: 'Cet email est déjà utilisé.' });
    }
    if (error instanceof User.base.Error.ValidationError) {
      return res.status(400).json({ message: 'Nom ou email invalide.' });
    }
    throw error;
  }
});

router.post('/login', async (req, res) => {
  const { email, password } = req.body || {};
  if (typeof email !== 'string' || !email.trim() || !validPassword(password)) {
    return res.status(400).json({ message: 'Email et mot de passe valide requis (1 à 72 octets).' });
  }

  // Le hachage est sélectionné explicitement uniquement pour la connexion.
  const user = await User.findOne({ email: email.trim() }).select('+passwordHash');
  if (!user?.passwordHash || !(await bcrypt.compare(password, user.passwordHash))) {
    return res.status(401).json({ message: 'Email ou mot de passe incorrect.' });
  }

  const token = jwt.sign({}, getJwtSecret(), {
    algorithm: 'HS256',
    subject: String(user._id),
    expiresIn: '1h',
  });
  return res.json({ token, user: publicUser(user) });
});

router.get('/me', authenticate, (req, res) => {
  res.json(publicUser(req.user));
});

module.exports = router;
