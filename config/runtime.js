function isVercel() {
  return process.env.VERCEL === '1' ||
    ['production', 'preview', 'development'].includes(process.env.VERCEL_ENV);
}

module.exports = { isVercel };
