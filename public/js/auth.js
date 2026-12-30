import { expiresAt, sessionKey } from './session.js';
import { confirmAction, setBusy, toast } from './interactions.js';

const form = document.querySelector('#auth-form');
const title = document.querySelector('#auth-title');
const description = document.querySelector('#auth-description');
const nameField = document.querySelector('#name-field');
const nameInput = document.querySelector('#name');
const email = document.querySelector('#email');
const password = document.querySelector('#password');
const toggle = document.querySelector('#toggle-password');
const eyeSlash = document.querySelector('#eye-slash');
const submit = document.querySelector('#submit');
const switchLabel = document.querySelector('#switch-label');
const switchLink = document.querySelector('#switch-link');
const forgotForm = document.querySelector('#forgot-form');
const resetForm = document.querySelector('#reset-form');
let resetToken;
let pending;
let registering = false;

function captureResetToken() {
  if (location.hash.startsWith('#reinitialisation=')) {
    resetToken = location.hash.slice('#reinitialisation='.length);
    history.replaceState(null, '', '#reinitialisation');
  }
}

function showPassword(visible) {
  password.type = visible ? 'text' : 'password';
  toggle.setAttribute('aria-label', visible ? 'Masquer le mot de passe' : 'Afficher le mot de passe');
  eyeSlash.style.display = visible ? '' : 'none';
}

function render() {
  registering = location.hash === '#inscription';
  const forgot = location.hash === '#mot-de-passe-oublie';
  const reset = location.hash === '#reinitialisation';
  const recovery = forgot || reset;
  form.hidden = recovery;
  forgotForm.hidden = !forgot;
  resetForm.hidden = !reset;
  document.querySelector('#switch-mode').hidden = recovery;
  document.querySelector('#recovery-back').hidden = !recovery;
  document.querySelector('#forgot-link').hidden = registering;
  title.textContent = forgot ? 'Mot de passe oublié' : reset ? 'Nouveau mot de passe'
    : registering ? 'Créer un compte' : 'Connexion';
  document.title = title.textContent + ' · ShareGuard';
  description.textContent = forgot ? 'Demandez un lien de réinitialisation par e-mail.'
    : reset ? 'Choisissez un nouveau mot de passe pour votre compte.'
    : registering ? 'Créez votre espace ShareGuard.' : 'Accédez à votre espace ShareGuard.';
  nameField.hidden = !registering;
  nameInput.disabled = !registering;
  nameInput.required = registering;
  password.autocomplete = registering ? 'new-password' : 'current-password';
  switchLabel.textContent = registering ? 'Déjà un compte ?' : 'Pas encore de compte ?';
  switchLink.textContent = registering ? 'Se connecter' : 'Créer un compte';
  switchLink.href = registering ? '#connexion' : '#inscription';
  setBusy(submit, Boolean(pending));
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

function endSession(message, expired = false, position = 'center') {
  sessionStorage.removeItem(sessionKey);
  history.replaceState(null, '', '/#connexion');
  render();
  toast(expired ? 'error' : 'info', expired ? 'Session terminée' : 'Déconnexion', message, { position });
  title.focus();
}

function openSession(token, user, freshLogin = false) {
  if (expiresAt(token) <= Date.now()) {
    endSession('Votre session a expiré. Reconnectez-vous.', true);
    return;
  }
  sessionStorage.setItem(sessionKey, token);
  if (freshLogin) sessionStorage.setItem('shareguard.login-confirmed', '1');
  location.replace(user.role === 'admin' ? '/dashboard.html#administration' : '/dashboard.html');
}

toggle.addEventListener('click', () => showPassword(password.type === 'password'));

window.addEventListener('hashchange', () => {
  pending?.abort();
  pending = undefined;
  password.value = '';
  showPassword(false);
  captureResetToken();
  if (location.hash !== '#reinitialisation') {
    resetToken = undefined;
    resetForm.reset();
  }
  render();
  title.focus();
});

async function submitRecovery(event) {
  event.preventDefault();
  if (pending) return;
  const isReset = event.currentTarget === resetForm;
  const button = event.currentTarget.querySelector('button[type="submit"]');
  const newPassword = document.querySelector('#reset-password').value;
  if (isReset && (!/^[a-f0-9]{64}$/.test(resetToken || '') ||
      newPassword !== document.querySelector('#reset-confirmation').value ||
      new TextEncoder().encode(newPassword).length > 72)) {
    toast('error', 'Réinitialisation impossible', !/^[a-f0-9]{64}$/.test(resetToken || '')
      ? 'Lien invalide. Demandez un nouveau lien.'
      : 'Les mots de passe doivent correspondre et contenir au plus 72 octets.');
    return;
  }
  if (isReset && !(await confirmAction({
    title: 'Réinitialiser le mot de passe ?',
    message: 'Votre ancien mot de passe ne sera plus utilisable et vos sessions seront fermées.',
    type: 'info',
  }))) return;
  const operation = new AbortController();
  pending = operation;
  setBusy(button, true);
  try {
    const result = await authRequest(isReset ? 'reset-password' : 'forgot-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(isReset ? { token: resetToken, newPassword }
        : { email: document.querySelector('#recovery-email').value }),
      signal: operation.signal,
    });
    if (pending !== operation) return;
    if (isReset) {
      resetToken = undefined;
      resetForm.reset();
      sessionStorage.removeItem(sessionKey);
      history.replaceState(null, '', '/#connexion');
      render();
      email.focus();
      toast('success', 'Mot de passe réinitialisé !', 'Connectez-vous avec votre nouveau mot de passe.');
    } else {
      toast('info', 'Demande enregistrée', result.message);
    }
  } catch (error) {
    if (pending === operation) toast('error', 'Demande impossible', error.message);
  } finally {
    setBusy(button, false);
    if (pending === operation) {
      pending = undefined;
      render();
    }
  }
}

forgotForm.addEventListener('submit', submitRecovery);
resetForm.addEventListener('submit', submitRecovery);

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (pending) return;
  const data = { email: email.value.trim(), password: password.value };
  if (new TextEncoder().encode(data.password).length > 72) {
    toast('error', 'Mot de passe invalide', 'Le mot de passe ne doit pas dépasser 72 octets.');
    password.focus();
    return;
  }
  if (registering) {
    data.nom = nameInput.value.trim();
    if (!data.nom) {
      toast('error', 'Nom requis', 'Renseignez votre nom.');
      nameInput.focus();
      return;
    }
  }

  const isRegistration = registering;
  const operation = new AbortController();
  pending = operation;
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
      toast('success', 'Compte créé !', 'Vous pouvez maintenant vous connecter.');
      password.focus();
    } else {
      openSession(result.token, result.user, true);
    }
  } catch (error) {
    if (pending === operation) {
      const position = !isRegistration && error.status === 401 ? 'top-center' : 'center';
      toast('error', isRegistration ? 'Inscription impossible' : 'Connexion impossible', error.message, { position });
    }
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
    else toast('error', 'Session indisponible', error.message);
  } finally {
    if (pending === operation) {
      pending = undefined;
      render();
    }
  }
}

captureResetToken();
render();
const reason = new URLSearchParams(location.search).get('session');
if (reason === 'expired') endSession('Votre session a expiré. Reconnectez-vous.', true);
else if (reason === 'logout') endSession('Vous êtes déconnecté.', false, 'top-center');
else if (reason === 'password-changed') {
  sessionStorage.removeItem(sessionKey);
  history.replaceState(null, '', '/#connexion');
  render();
  toast('success', 'Mot de passe modifié !', 'Reconnectez-vous avec votre nouveau mot de passe.');
}
else if (forgotForm.hidden && resetForm.hidden) restoreSession();
