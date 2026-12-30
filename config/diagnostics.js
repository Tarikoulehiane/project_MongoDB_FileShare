const safeCodes = new Set([
  'ENOTFOUND', 'ENODATA', 'EAI_AGAIN', 'ESERVFAIL', 'ECONNREFUSED', 'ETIMEDOUT',
  'ECONNRESET', 'ERR_TLS_CERT_ALTNAME_INVALID', 'CERT_HAS_EXPIRED',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'SELF_SIGNED_CERT_IN_CHAIN',
]);

function failureDetails(error) {
  const sources = new Set();
  const queue = [error];
  while (queue.length && sources.size < 20) {
    const item = queue.shift();
    if (!item || typeof item !== 'object' || sources.has(item)) continue;
    sources.add(item);
    queue.push(item.cause, item.reason);
    if (item.servers instanceof Map) {
      for (const server of item.servers.values()) queue.push(server.error);
    }
  }
  const errors = [...sources];
  const codes = [...new Set(errors.map((item) => item.code)
    .filter((code) => Number.isSafeInteger(code) || safeCodes.has(code)))];
  const any = (predicate) => errors.some(predicate);
  let reason = 'UNEXPECTED_ERROR';
  if (any((item) => item.code === 18 || item.codeName === 'AuthenticationFailed' ||
      /bad auth|authentication failed/i.test(item.message || ''))) reason = 'MONGODB_AUTHENTICATION';
  else if (any((item) => item.code === 13 || item.codeName === 'Unauthorized')) reason = 'MONGODB_PERMISSIONS';
  else if (any((item) => item.code === 85 || item.code === 86 ||
      ['IndexOptionsConflict', 'IndexKeySpecsConflict'].includes(item.codeName))) reason = 'MONGODB_INDEX_CONFLICT';
  else if (codes.includes(11000)) reason = 'MONGODB_DUPLICATE_KEY';
  else if (codes.some((code) => ['ENOTFOUND', 'ENODATA', 'EAI_AGAIN', 'ESERVFAIL'].includes(code))) reason = 'MONGODB_DNS';
  else if (codes.some((code) => /TLS|CERT/.test(String(code)))) reason = 'MONGODB_TLS';
  else if (any((item) => item.name === 'MongoParseError')) reason = 'MONGODB_URI_INVALID';
  else if (any((item) => item.name === 'MongoServerSelectionError' || item.name === 'MongoNetworkError') ||
      codes.some((code) => ['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT'].includes(code))) reason = 'MONGODB_NETWORK';
  else if (any((item) => item.name === 'ValidationError')) reason = 'MODEL_VALIDATION';
  return { reason, codes };
}

class StartupError extends Error {
  constructor(stage, cause) {
    super('Initialisation ShareGuard impossible.', { cause });
    this.stage = stage;
  }
}

function logFailure(error, context = {}) {
  const stage = error instanceof StartupError ? error.stage : 'request';
  const details = failureDetails(error);
  if (stage.startsWith('env.') && details.reason === 'UNEXPECTED_ERROR') {
    details.reason = 'INVALID_CONFIGURATION';
  }
  // Ne jamais journaliser message, stack, hôte, URI, corps ou en-têtes.
  console.error('Erreur interne de FileShare :', { ...context, stage, ...details });
}

module.exports = { StartupError, logFailure };
