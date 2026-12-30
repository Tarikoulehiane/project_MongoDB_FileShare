function getJwtSecret() {
  const secret = process.env.JWT_SECRET;
  if (!secret || Buffer.byteLength(secret, 'utf8') < 32) {
    throw new Error('Renseignez JWT_SECRET dans .env avec un secret aléatoire d’au moins 32 octets.');
  }
  return secret;
}

module.exports = getJwtSecret;
