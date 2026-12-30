const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const path = require('node:path');
const { test } = require('node:test');
const bcrypt = require('bcrypt');
const mongoose = require('mongoose');
const app = require('../app');
const connectDB = require('../config/db');
const getJwtSecret = require('../config/jwt');
const User = require('../models/User');

require('dotenv').config({ path: path.join(__dirname, '../.env'), quiet: true });

test('API d’authentification sur fileshare', async (t) => {
  const account = {
    nom: 'Compte de test temporaire',
    email: `auth-${randomUUID()}@fileshare.test`,
    password: randomUUID(),
  };

  getJwtSecret();
  await connectDB();
  t.after(async () => {
    // Ne supprimer que le compte temporaire à l’adresse générée pour ce lancement.
    try {
      await User.deleteOne({ email: account.email });
    } finally {
      await mongoose.disconnect();
    }
  });
  await User.init();
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/auth`;
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));

  function post(route, body) {
    return fetch(base + route, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  await t.test('refuse le rôle admin à l’inscription', async () => {
    const response = await post('/register', { ...account, role: 'admin' });
    assert.equal(response.status, 400);
    assert.equal(await User.exists({ email: account.email }), null);
  });

  await t.test('refuse un formulaire avec un email invalide', async () => {
    const response = await post('/register', { ...account, email: 'sans-arobase' });
    assert.equal(response.status, 400);
    assert.equal(await User.exists({ email: account.email }), null);
  });

  await t.test('inscrit un utilisateur et stocke un hachage bcrypt', async () => {
    const response = await post('/register', account);
    assert.equal(response.status, 201);
    const user = await response.json();
    assert.equal(user.email, account.email);
    assert.equal(user.role, 'user');
    assert.equal(Object.hasOwn(user, 'passwordHash'), false);
    const stored = await User.findById(user._id).select('+passwordHash');
    assert.notEqual(stored.passwordHash, account.password);
    assert.ok(await bcrypt.compare(account.password, stored.passwordHash));
  });

  await t.test('refuse un email en double', async () => {
    const response = await post('/register', account);
    assert.equal(response.status, 409);
    assert.equal(await User.countDocuments({ email: account.email }), 1);
  });

  await t.test('connecte et autorise la lecture du profil', async () => {
    const response = await post('/login', account);
    assert.equal(response.status, 200);
    const { token, user } = await response.json();
    assert.equal(typeof token, 'string');
    assert.equal(Object.hasOwn(user, 'passwordHash'), false);
    const profile = await fetch(base + '/me', { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(profile.status, 200);
    assert.deepEqual(await profile.json(), user);
  });

  await t.test('refuse un mot de passe incorrect', async () => {
    const response = await post('/login', { ...account, password: randomUUID() });
    assert.equal(response.status, 401);
    assert.equal(Object.hasOwn(await response.json(), 'token'), false);
  });

  await t.test('refuse le profil sans jeton ou avec un jeton invalide', async () => {
    assert.equal((await fetch(base + '/me')).status, 401);
    const invalid = await fetch(base + '/me', { headers: { Authorization: 'Bearer invalide' } });
    assert.equal(invalid.status, 401);
  });
});
