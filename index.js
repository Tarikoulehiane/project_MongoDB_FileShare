const path = require('node:path');
require('dotenv').config({ path: path.join(__dirname, '.env'), quiet: true });

const app = require('./app');
const initialize = require('./config/initialize');
const User = require('./models/User');
const { isVercel } = require('./config/runtime');
const { logFailure } = require('./config/diagnostics');

const port = Number(process.env.PORT || 3000);
const production = process.env.NODE_ENV === 'production';
const host = production ? '0.0.0.0' : '127.0.0.1';

async function startServer() {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT doit être un entier compris entre 1 et 65535.');
  }

  await initialize();
  app.listen(port, host, (error) => {
    if (error) {
      console.error(`Impossible de démarrer Express sur le port ${port} : ${error.code}.`);
      process.exit(1);
    }
    console.log(`Serveur FileShare à l’écoute sur http://${host}:${port}.`);
  });
}

if (require.main === module && !isVercel()) startServer().catch(async (error) => {
  logFailure(error, { phase: 'startup' });
  process.exitCode = 1;
  await User.db.close();
});

module.exports = app;
