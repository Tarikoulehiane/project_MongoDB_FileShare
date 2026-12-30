const nodemailer = require('nodemailer');
const getAppOrigin = require('../config/app-url');

async function sendResetLink(email, token) {
  const { SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD, SMTP_FROM, APP_URL } = process.env;
  if (!SMTP_HOST || !SMTP_PORT || !SMTP_FROM || !APP_URL || Boolean(SMTP_USER) !== Boolean(SMTP_PASSWORD)) {
    throw new Error('Configuration SMTP incomplète.');
  }
  const port = Number(SMTP_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Port SMTP invalide.');
  const url = new URL('/', getAppOrigin());
  // Le fragment n’est jamais transmis au serveur HTTP ni aux journaux d’accès.
  url.hash = 'reinitialisation=' + token;
  const transport = nodemailer.createTransport({
    host: SMTP_HOST,
    port,
    secure: port === 465,
    requireTLS: port !== 465 && process.env.NODE_ENV === 'production',
    auth: SMTP_USER ? { user: SMTP_USER, pass: SMTP_PASSWORD } : undefined,
    connectionTimeout: 8000,
    greetingTimeout: 8000,
    socketTimeout: 12000,
  });
  await transport.sendMail({
    from: SMTP_FROM,
    to: email,
    subject: 'Réinitialisation du mot de passe ShareGuard',
    text: `Pour choisir un nouveau mot de passe, ouvrez ce lien valable 15 minutes :\n\n${url.href}\n\nSi vous n’êtes pas à l’origine de la demande, ignorez cet email.`,
  });
}

module.exports = { sendResetLink };
