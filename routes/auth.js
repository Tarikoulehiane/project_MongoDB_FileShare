const express = require('express');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const { randomBytes, createHash } = require('node:crypto');
const User = require('../models/User');
const resetMail = require('../services/reset-mail');
const getJwtSecret = require('../config/jwt');
const { authenticate } = require('../middleware/auth');

const router = express.Router();
const resetLifetime = 15 * 60 * 1000;
const resetCooldown = 60 * 1000;
const resetRequests = new Map();
const resetReply = { message: 'Si cette adresse correspond à un compte, un lien de réinitialisation vous sera envoyé.' };
const emailCollation = { locale: 'en', strength: 2 };

function normalizeEmail(email) {
  return typeof email === 'string' ? email.trim().toLowerCase() : '';
}

function validEmail(email) {
  return email.length <= 254 && User.schema.path('email').options.match.test(email);
}

function hashResetToken(token) {
  return createHash('sha256').update(token).digest('hex');
}

function limitResetRequests(req, res, next) {
  const now = Date.now();
  for (const [ip, entry] of resetRequests) {
    if (entry.until <= now) resetRequests.delete(ip);
  }
  const entry = resetRequests.get(req.ip) ?? { count: 0, until: now + resetLifetime };
  if (entry.count >= 8 || (!resetRequests.has(req.ip) && resetRequests.size >= 10000)) {
    res.set('Retry-After', String(Math.ceil((entry.until - now) / 1000)));
    return res.status(429).json({ message: 'Trop de demandes. Réessayez dans quelques minutes.' });
  }
  entry.count += 1;
  resetRequests.set(req.ip, entry);
  next();
}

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
  let user = await User.findOne({ email: email.trim() }).select('+passwordHash +tokenVersion');
  if (!user && normalizeEmail(email) !== email.trim()) {
    user = await User.findOne({ email: normalizeEmail(email) }).select('+passwordHash +tokenVersion');
  }
  if (!user?.passwordHash || !(await bcrypt.compare(password, user.passwordHash))) {
    return res.status(401).json({ message: 'Email ou mot de passe incorrect.' });
  }

  const token = jwt.sign({ ver: user.tokenVersion ?? 0 }, getJwtSecret(), {
    algorithm: 'HS256',
    subject: String(user._id),
    expiresIn: '1h',
  });
  return res.json({ token, user: publicUser(user) });
});

router.get('/me', authenticate, (req, res) => {
  res.json(publicUser(req.user));
});

router.patch('/profile', authenticate, async (req, res) => {
  const { nom, email, currentPassword } = req.body || {};
  const fields = Object.keys(req.body || {});
  const normalizedEmail = email === undefined ? undefined : normalizeEmail(email);
  if (fields.some((key) => !['nom', 'email', 'currentPassword'].includes(key)) ||
      (nom === undefined && email === undefined) ||
      (nom !== undefined && (typeof nom !== 'string' || !nom.trim())) ||
      (normalizedEmail !== undefined && !validEmail(normalizedEmail))) {
    return res.status(400).json({ message: 'Nom ou adresse e-mail invalide.' });
  }

  const updates = {};
  const filter = { _id: req.user._id };
  if (nom !== undefined) updates.nom = nom;
  if (normalizedEmail !== undefined && normalizedEmail !== req.user.email) {
    const user = await User.findById(req.user._id).select('+passwordHash');
    if (!validPassword(currentPassword) || !user || !(await bcrypt.compare(currentPassword, user.passwordHash))) {
      return res.status(403).json({ message: 'Mot de passe actuel incorrect.' });
    }
    if (await User.exists({ email: normalizedEmail, _id: { $ne: user._id } }).collation(emailCollation)) {
      return res.status(409).json({ message: 'Cet email est déjà utilisé.' });
    }
    filter.passwordHash = user.passwordHash;
    filter.email = req.user.email;
    updates.email = normalizedEmail;
  }
  if (!Object.keys(updates).length) return res.json(publicUser(req.user));

  try {
    const update = { $set: updates };
    if (updates.email) update.$unset = { passwordReset: '' };
    const user = await User.findOneAndUpdate(filter, update, { returnDocument: 'after', runValidators: true });
    if (!user) return res.status(409).json({ message: 'Le profil a changé. Réessayez.' });
    return res.json(publicUser(user));
  } catch (error) {
    if (error.code === 11000 && error.keyPattern?.email === 1) {
      return res.status(409).json({ message: 'Cet email est déjà utilisé.' });
    }
    throw error;
  }
});

function passwordUpdate(passwordHash) {
  return { $set: { passwordHash }, $unset: { passwordReset: '' }, $inc: { tokenVersion: 1 } };
}

router.patch('/password', authenticate, async (req, res) => {
  const { currentPassword, newPassword } = req.body || {};
  if (!validPassword(currentPassword) || !validPassword(newPassword) || Object.keys(req.body || {}).length !== 2) {
    return res.status(400).json({ message: 'Les mots de passe doivent contenir entre 1 et 72 octets.' });
  }
  const user = await User.findById(req.user._id).select('+passwordHash');
  if (!user || !(await bcrypt.compare(currentPassword, user.passwordHash))) {
    return res.status(403).json({ message: 'Mot de passe actuel incorrect.' });
  }
  const result = await User.updateOne(
    { _id: user._id, passwordHash: user.passwordHash },
    passwordUpdate(await bcrypt.hash(newPassword, 12)),
    { runValidators: true }
  );
  if (!result.modifiedCount) return res.status(409).json({ message: 'Le mot de passe a changé. Réessayez.' });
  res.sendStatus(204);
});

router.post('/forgot-password', limitResetRequests, async (req, res) => {
  const email = normalizeEmail(req.body?.email);
  if (!validEmail(email)) return res.status(400).json({ message: 'Adresse e-mail invalide.' });

  // Préférer la correspondance exacte pour les anciens comptes dont la casse a été conservée.
  let account = await User.findOne({ email: req.body.email.trim() }).select('email');
  if (!account) {
    const matches = await User.find({ email }).collation(emailCollation).select('email').limit(2);
    if (matches.length === 1) account = matches[0];
  }
  if (account) {
    const now = Date.now();
    const token = randomBytes(32).toString('hex');
    const tokenHash = hashResetToken(token);
    // Une demande par compte et par minute, même depuis plusieurs IP.
    const updated = await User.updateOne({
      _id: account._id, email: account.email,
      $or: [
        { 'passwordReset.expiresAt': { $exists: false } },
        { 'passwordReset.expiresAt': { $lte: new Date(now + resetLifetime - resetCooldown) } },
      ],
    }, { $set: { passwordReset: { tokenHash, expiresAt: new Date(now + resetLifetime) } } });
    if (updated.modifiedCount) {
      // Ne pas faire dépendre la réponse HTTP de la livraison SMTP.
      void resetMail.sendResetLink(account.email, token).catch(() => {
        console.error('Impossible d’envoyer un email de réinitialisation ShareGuard.');
      });
    }
  }
  res.status(202).json(resetReply);
});

router.post('/reset-password', async (req, res) => {
  const { token, newPassword } = req.body || {};
  if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token) || !validPassword(newPassword)) {
    return res.status(400).json({ message: 'Lien ou nouveau mot de passe invalide.' });
  }
  const validToken = () => ({
    'passwordReset.tokenHash': hashResetToken(token),
    'passwordReset.expiresAt': { $gt: new Date() },
  });
  const account = await User.exists(validToken());
  if (!account) return res.status(400).json({ message: 'Lien invalide, expiré ou déjà utilisé.' });
  const passwordHash = await bcrypt.hash(newPassword, 12);
  // Revérifier l’empreinte et l’expiration lors de l’écriture atomique.
  const result = await User.updateOne({ _id: account._id, ...validToken() }, passwordUpdate(passwordHash), {
    runValidators: true,
  });
  if (!result.modifiedCount) return res.status(400).json({ message: 'Lien invalide, expiré ou déjà utilisé.' });
  res.sendStatus(204);
});

module.exports = router;
