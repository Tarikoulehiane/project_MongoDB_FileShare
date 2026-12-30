function maxUploadBytes() {
  const mib = Number(process.env.MAX_UPLOAD_MIB ?? 100);
  const bytes = mib * 1024 * 1024;
  if (!Number.isInteger(mib) || mib < 1 || !Number.isSafeInteger(bytes)) {
    throw new Error('MAX_UPLOAD_MIB doit être un nombre entier positif de Mio.');
  }
  return bytes;
}

module.exports = maxUploadBytes;
