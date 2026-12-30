const getAppOrigin = require('../config/app-url');

function withShareUrl(file) {
  if (file?.metadata?.visibility !== 'public') return file;
  const origin = process.env.NODE_ENV === 'production' || process.env.VERCEL === '1' ? getAppOrigin() : '';
  return { ...file, shareUrl: `${origin}/share/${file._id}` };
}

module.exports = withShareUrl;
