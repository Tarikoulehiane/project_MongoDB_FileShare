const assert = require('node:assert/strict');
const { randomUUID, createHash } = require('node:crypto');
const { once } = require('node:events');
const path = require('node:path');
const { test } = require('node:test');
const bcrypt = require('bcrypt');
const mongoose = require('mongoose');
const app = require('../app');
const connectDB = require('../config/db');
const getJwtSecret = require('../config/jwt');
const User = require('../models/User');
const resetMail = require('../services/reset-mail');

require('dotenv').config({ path: path.join(__dirname, '../.env'), quiet: true });

test('API d’authentification sur fileshare', async (t) => {
  const account = {
    nom: 'Compte de test temporaire',
    email: `auth-${randomUUID()}@fileshare.test`,
    password: randomUUID(),
  };
  const changedEmail = `changed-${randomUUID()}@fileshare.test`;
  const occupiedEmail = `occupied-${randomUUID()}@fileshare.test`;
  const accountIds = [];

  getJwtSecret();
  await connectDB();
  t.after(async () => {
    // L’identifiant reste stable même si le test change l’adresse du compte.
    try {
      await User.deleteMany({ _id: { $in: accountIds } });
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

  async function post(route, body) {
    const response = await fetch(base + route, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (route === '/register' && response.status === 201) {
      accountIds.push((await response.clone().json())._id);
    }
    return response;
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

  let userId;
  let updatedToken;
  const changedPassword = randomUUID();

  function patch(route, token, data) {
    return fetch(base + route, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
  }

  function profile(token) {
    return fetch(base + '/me', { headers: { Authorization: `Bearer ${token}` } });
  }

  await t.test('modifie le profil sans changer le rôle et protège les modifications sensibles', async () => {
    const login = await (await post('/login', account)).json();
    userId = login.user._id;
    const { token } = login;
    const name = await patch('/profile', token, { nom: 'Nom modifié' });
    assert.equal(name.status, 200);
    assert.equal((await name.json()).nom, 'Nom modifié');
    assert.equal((await patch('/profile', token, { role: 'admin' })).status, 400);
    assert.equal((await patch('/profile', token, { email: changedEmail })).status, 403);
    assert.equal((await patch('/profile', token, {
      email: changedEmail, currentPassword: 'incorrect',
    })).status, 403);
    assert.equal((await post('/register', { ...account, email: occupiedEmail })).status, 201);
    assert.equal((await patch('/profile', token, {
      email: occupiedEmail.toUpperCase(), currentPassword: account.password,
    })).status, 409);

    const emailChange = await patch('/profile', token, {
      email: `  ${changedEmail.toUpperCase()}  `, currentPassword: account.password,
    });
    assert.equal(emailChange.status, 200);
    const updated = await emailChange.json();
    assert.equal(updated.email, changedEmail);
    assert.equal(updated._id, userId);
    assert.equal(updated.role, 'user');
    assert.equal(Object.hasOwn(updated, 'passwordHash'), false);
    assert.equal((await profile(token)).status, 200);

    assert.equal((await patch('/password', token, {
      currentPassword: 'incorrect', newPassword: changedPassword,
    })).status, 403);
    assert.equal((await patch('/password', token, {
      currentPassword: account.password, newPassword: changedPassword,
    })).status, 204);
    assert.equal((await profile(token)).status, 401);
    assert.equal((await post('/login', { email: changedEmail, password: account.password })).status, 401);
    const relogin = await post('/login', { email: changedEmail, password: changedPassword });
    assert.equal(relogin.status, 200);
    updatedToken = (await relogin.json()).token;
    assert.equal((await profile(updatedToken)).status, 200);
  });

  await t.test('réinitialise par email sans révéler les comptes ni réutiliser un lien', async (subtest) => {
    const messages = [];
    subtest.mock.method(resetMail, 'sendResetLink', async (email, token) => {
      messages.push({ email, token });
    });
    const unknown = await post('/forgot-password', { email: 'absent-' + randomUUID() + '@fileshare.test' });
    const known = await post('/forgot-password', { email: changedEmail });
    assert.equal(unknown.status, 202);
    assert.equal(known.status, 202);
    const reply = await known.json();
    assert.deepEqual(await unknown.json(), reply);
    assert.deepEqual(Object.keys(reply), ['message']);
    assert.equal(messages.length, 1);
    assert.equal(messages[0].email, changedEmail);
    const stored = await User.findById(userId).select('+passwordReset').lean();
    assert.equal(stored.passwordReset.tokenHash, createHash('sha256').update(messages[0].token).digest('hex'));
    assert.deepEqual(Object.keys(stored.passwordReset).sort(), ['expiresAt', 'tokenHash']);
    assert.ok(stored.passwordReset.expiresAt.getTime() > Date.now() + 14 * 60 * 1000);
    assert.equal((await post('/forgot-password', { email: changedEmail })).status, 202);
    assert.equal(messages.length, 1);

    const newPassword = randomUUID();
    const reset = (token) => post('/reset-password', { token, newPassword });
    assert.equal((await reset('a'.repeat(64))).status, 400);
    await User.updateOne({ _id: userId }, { $set: { 'passwordReset.expiresAt': new Date(0) } });
    assert.equal((await reset(messages[0].token)).status, 400);
    assert.equal((await post('/forgot-password', { email: changedEmail })).status, 202);
    assert.equal(messages.length, 2);
    const { token } = messages[1];
    const attempts = await Promise.all([reset(token), reset(token)]);
    assert.deepEqual(attempts.map((response) => response.status).sort(), [204, 400]);
    assert.equal((await reset(token)).status, 400);
    assert.equal((await profile(updatedToken)).status, 401);
    assert.equal((await post('/login', { email: changedEmail, password: changedPassword })).status, 401);
    assert.equal((await post('/login', { email: changedEmail, password: newPassword })).status, 200);
    assert.equal((await User.findById(userId).select('+passwordReset')).passwordReset, undefined);

    for (let request = 0; request < 4; request += 1) {
      assert.equal((await post('/forgot-password', { email: 'absent@example.test' })).status, 202);
    }
    assert.equal((await post('/forgot-password', { email: changedEmail })).status, 429);
  });
});
