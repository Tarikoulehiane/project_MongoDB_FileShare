const { isVercel } = require('./runtime');

function getAppOrigin() {
  let url;
  try {
    url = new URL(process.env.APP_URL);
  } catch {
    throw new Error('APP_URL doit être une origine HTTP ou HTTPS valide.');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
      url.pathname !== '/' || url.search || url.hash) {
    throw new Error('APP_URL doit contenir uniquement une origine HTTP ou HTTPS.');
  }
  if ((process.env.NODE_ENV === 'production' || isVercel()) && url.protocol !== 'https:') {
    throw new Error('APP_URL doit utiliser HTTPS en production.');
  }
  return url.origin;
}

module.exports = getAppOrigin;
