const getAppOrigin = require('../config/app-url');
const { isVercel } = require('../config/runtime');

function withShareUrl(file) {
  if (file?.metadata?.visibility !== 'public') return file;
  const origin = process.env.NODE_ENV === 'production' || isVercel() ? getAppOrigin() : '';
  return { ...file, shareUrl: `${origin}/share/${file._id}` };
}

module.exports = withShareUrl;
