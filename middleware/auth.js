const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const User = require('../models/User');
const getJwtSecret = require('../config/jwt');

async function authenticate(req, res, next) {
  const bearer = /^Bearer (\S+)$/i.exec(req.get('Authorization') || '');
  if (!bearer) {
    return res.status(401).json({ message: 'Jeton Bearer requis.' });
  }

  const secret = getJwtSecret();
  let payload;
  try {
    payload = jwt.verify(bearer[1], secret, { algorithms: ['HS256'] });
  } catch {
    return res.status(401).json({ message: 'Jeton invalide ou expiré.' });
  }
  if (!mongoose.isObjectIdOrHexString(payload?.sub)) {
    return res.status(401).json({ message: 'Jeton invalide.' });
  }

  // Relire le compte et son rôle actuel, sans récupérer le hachage.
  const user = await User.findById(payload.sub).select('_id nom email role createdAt +tokenVersion').lean();
  if (!user) {
    return res.status(401).json({ message: 'Compte introuvable.' });
  }
  // Les anciens comptes et JWT sans version restent valables jusqu’au premier changement.
  if ((payload.ver ?? 0) !== (user.tokenVersion ?? 0)) {
    return res.status(401).json({ message: 'Session révoquée. Reconnectez-vous.' });
  }
  delete user.tokenVersion;
  req.user = user;
  next();
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ message: 'Authentification requise.' });
    if (!roles.includes(req.user.role)) {
      return res.status(403).json({ message: 'Rôle non autorisé.' });
    }
    next();
  };
}

module.exports = { authenticate, requireRole };
