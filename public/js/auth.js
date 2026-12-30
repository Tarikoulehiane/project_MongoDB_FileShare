import { expiresAt, sessionKey } from './session.js';

const form = document.querySelector('#auth-form');
const title = document.querySelector('#auth-title');
const description = document.querySelector('#auth-description');
const feedback = document.querySelector('#feedback');
const nameField = document.querySelector('#name-field');
const nameInput = document.querySelector('#name');
const email = document.querySelector('#email');
const password = document.querySelector('#password');
const toggle = document.querySelector('#toggle-password');
const eyeSlash = document.querySelector('#eye-slash');
const submit = document.querySelector('#submit');
const switchLabel = document.querySelector('#switch-label');
const switchLink = document.querySelector('#switch-link');
let pending;
let registering = false;

function notify(message = '', isError = false) {
  feedback.textContent = message;
  feedback.dataset.error = String(isError);
  feedback.hidden = !message;
}

function showPassword(visible) {
  password.type = visible ? 'text' : 'password';
  toggle.setAttribute('aria-label', visible ? 'Masquer le mot de passe' : 'Afficher le mot de passe');
  eyeSlash.style.display = visible ? '' : 'none';
}

function render() {
  registering = location.hash === '#inscription';
  title.textContent = registering ? 'Créer un compte' : 'Connexion';
  document.title = title.textContent + ' · ShareGuard';
  description.textContent = registering ? 'Créez votre espace ShareGuard.' : 'Accédez à votre espace ShareGuard.';
  nameField.hidden = !registering;
  nameInput.disabled = !registering;
  nameInput.required = registering;
  password.autocomplete = registering ? 'new-password' : 'current-password';
  switchLabel.textContent = registering ? 'Déjà un compte ?' : 'Pas encore de compte ?';
  switchLink.textContent = registering ? 'Se connecter' : 'Créer un compte';
  switchLink.href = registering ? '#connexion' : '#inscription';
  submit.disabled = Boolean(pending);
  form.setAttribute('aria-busy', String(Boolean(pending)));
  submit.textContent = pending ? (registering ? 'Création en cours…' : 'Connexion en cours…')
    : registering ? 'Créer un compte' : 'Se connecter';
}

async function authRequest(route, options) {
  let response;
  try {
    response = await fetch('/api/auth/' + route, options);
  } catch (error) {
    if (error.name === 'AbortError') throw error;
    throw new Error('Impossible de joindre ShareGuard. Réessayez.');
  }
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const error = new Error(body?.message || 'La demande n’a pas abouti. Réessayez.');
    error.status = response.status;
    throw error;
  }
  return body;
}

function endSession(message, expired = false) {
  sessionStorage.removeItem(sessionKey);
  history.replaceState(null, '', '/#connexion');
  render();
  notify(message, expired);
  title.focus();
}

function openSession(token, user) {
  if (expiresAt(token) <= Date.now()) {
    endSession('Votre session a expiré. Reconnectez-vous.', true);
    return;
  }
  sessionStorage.setItem(sessionKey, token);
  location.replace(user.role === 'admin' ? '/dashboard.html#administration' : '/dashboard.html');
}

toggle.addEventListener('click', () => showPassword(password.type === 'password'));

window.addEventListener('hashchange', () => {
  pending?.abort();
  pending = undefined;
  password.value = '';
  showPassword(false);
  notify();
  render();
  title.focus();
});

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (pending) return;
  const data = { email: email.value.trim(), password: password.value };
  if (new TextEncoder().encode(data.password).length > 72) {
    notify('Le mot de passe ne doit pas dépasser 72 octets.', true);
    password.focus();
    return;
  }
  if (registering) {
    data.nom = nameInput.value.trim();
    if (!data.nom) {
      notify('Renseignez votre nom.', true);
      nameInput.focus();
      return;
    }
  }

  const isRegistration = registering;
  const operation = new AbortController();
  pending = operation;
  notify();
  render();
  try {
    const result = await authRequest(isRegistration ? 'register' : 'login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
      signal: operation.signal,
    });
    if (pending !== operation) return;
    password.value = '';
    showPassword(false);
    if (isRegistration) {
      history.replaceState(null, '', '#connexion');
      render();
      notify('Compte créé. Connectez-vous avec votre mot de passe.');
      password.focus();
    } else {
      openSession(result.token, result.user);
    }
  } catch (error) {
    if (pending === operation) notify(error.message, true);
  } finally {
    if (pending === operation) {
      pending = undefined;
      render();
    }
  }
});

async function restoreSession() {
  const token = sessionStorage.getItem(sessionKey);
  if (!token) return;
  if (expiresAt(token) <= Date.now()) {
    endSession('Votre session a expiré. Reconnectez-vous.', true);
    return;
  }
  const operation = new AbortController();
  pending = operation;
  render();
  try {
    const user = await authRequest('me', {
      headers: { Authorization: `Bearer ${token}` },
      signal: operation.signal,
    });
    if (pending === operation) openSession(token, user);
  } catch (error) {
    if (pending !== operation) return;
    if (error.status === 401) endSession('Votre session n’est plus valide. Reconnectez-vous.', true);
    else notify(error.message, true);
  } finally {
    if (pending === operation) {
      pending = undefined;
      render();
    }
  }
}

render();
const reason = new URLSearchParams(location.search).get('session');
if (reason === 'expired') endSession('Votre session a expiré. Reconnectez-vous.', true);
else if (reason === 'logout') endSession('Vous êtes déconnecté.');
else restoreSession();
