import { expiresAt, sessionKey } from './session.js';

const element = (id) => document.getElementById(id);
const status = element('status');
const navigation = element('navigation');
const search = element('search');
const rows = element('rows');
const uploadDialog = element('upload-dialog');
const uploadForm = element('upload-form');
const uploadStatus = element('upload-status');
const uploadProgress = element('upload-progress');
const uploadButton = element('submit-import');
const cancelImport = element('cancel-import');
const renameDialog = element('rename-dialog');
const renameInput = element('rename-filename');
const renameStatus = element('rename-status');
const submitRename = element('submit-rename');
const cancelRename = element('cancel-rename');
const reportDialog = element('report-dialog');
const reportForm = element('report-form');
const submitReport = element('submit-report');
const cancelReport = element('cancel-report');
const reportedFiles = new Set();
const reportReasons = Object.fromEntries(
  Array.from(element('report-reason').options).map((option) => [option.value, option.textContent])
);
const reportStatuses = { pending: 'En attente', dismissed: 'Rejeté', resolved: 'Résolu' };
const token = sessionStorage.getItem(sessionKey);
const expiry = token ? expiresAt(token) : 0;
const dateFormat = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'medium' });
const numberFormat = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 1 });

let account;
let files = [];
let view = 'own';
let loaded = false;
let loading = false;
let listRequest = 0;
let leaving = false;
let uploading = false;
let renameTarget;
let reportTarget;
let reportsRequest = 0;

function message(node, text = '', error = false) {
  node.textContent = text;
  node.dataset.error = String(error);
  node.hidden = !text;
}

function leave(reason) {
  leaving = true;
  sessionStorage.removeItem(sessionKey);
  element('workspace').hidden = true;
  location.replace(reason ? '/?session=' + reason + '#connexion' : '/');
}

function checkSession() {
  if (leaving) return false;
  if (!token || Date.now() >= expiry) {
    leave(token ? 'expired' : '');
    return false;
  }
  return true;
}

async function api(path, options = {}) {
  if (!checkSession()) throw new Error('Session expirée.');
  let response;
  try {
    response = await fetch(path, {
      ...options, cache: 'no-store',
      headers: { ...options.headers, Authorization: `Bearer ${token}` },
    });
  } catch {
    throw new Error('Impossible de joindre ShareGuard. Réessayez.');
  }
  if (response.status === 401) leave('expired');
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw Object.assign(new Error(body?.message || 'La demande n’a pas abouti.'), { status: response.status });
  }
  return response;
}

function sizeLabel(bytes) {
  const units = ['o', 'Kio', 'Mio', 'Gio', 'Tio'];
  let unit = 0;
  while (bytes >= 1024 && unit < units.length - 1) {
    bytes /= 1024;
    unit += 1;
  }
  return `${numberFormat.format(bytes)} ${units[unit]}`;
}

function isPublic(file) {
  return file.metadata?.visibility === 'public';
}

function isOwner(file) {
  return file.metadata?.ownerId === account._id;
}

// Pictogrammes filaires locaux, sur la même grille de 24 unités.
const actionPaths = {
  download: 'M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4',
  link: 'M10 14l4-4m-6 6-1 1a3.5 3.5 0 0 1-5-5l4-4a3.5 3.5 0 0 1 5 0m2 8a3.5 3.5 0 0 0 5 0l4-4a3.5 3.5 0 0 0-5-5l-1 1',
  lock: 'M7 10V7a5 5 0 0 1 10 0v3m-9 0h8a3 3 0 0 1 3 3v5a3 3 0 0 1-3 3H8a3 3 0 0 1-3-3v-5a3 3 0 0 1 3-3m4 5v2',
  globe: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM3 12h18M12 3a15 15 0 0 1 0 18m0-18a15 15 0 0 0 0 18',
  trash: 'M3 6h18M9 6V3h6v3M6 6l1 14h10l1-14m-8 4v6m4-6v6',
  pencil: 'm15 5 4 4M4 20l4.5-1 11-11a2.8 2.8 0 0 0-4-4l-11 11L4 20Z',
  flag: 'M4 22V3m0 1c5-4 9 4 16 0v11c-7 4-11-4-16 0',
  dismiss: 'M6 6l12 12M18 6 6 18',
};

function actionIcon(iconName) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  path.setAttribute('d', actionPaths[iconName]);
  svg.append(path);
  return svg;
}

function appendAction(cell, iconName, label, handler) {
  const button = document.createElement('button');
  button.type = 'button';
  button.title = label;
  button.setAttribute('aria-label', label);
  if (iconName === 'trash') button.classList.add('danger');
  button.append(actionIcon(iconName));
  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      await handler();
    } catch (error) {
      if (!leaving) message(status, error.message, true);
    } finally {
      button.disabled = false;
    }
  });
  cell.append(button);
  return button;
}

async function download(file, refreshFiles = true) {
  const response = await api(`/api/files/${file._id}/download`);
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = file.filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  if (refreshFiles && view !== 'reports') await loadFiles('', file);
}

async function copyLink(file) {
  if (!navigator.clipboard) throw new Error('Le navigateur ne permet pas de copier le lien ici.');
  await navigator.clipboard.writeText(new URL(file.shareUrl, location.origin).href);
  message(status, 'Lien de partage copié.');
}

async function changeVisibility(file) {
  await api(`/api/files/${file._id}/visibility`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ visibility: isPublic(file) ? 'private' : 'public' }),
  });
  await loadFiles('Visibilité mise à jour.');
}

async function removeFile(file) {
  if (!confirm(`Supprimer « ${file.filename} » ? Cette action est définitive.`)) return;
  await api(`/api/files/${file._id}`, { method: 'DELETE' });
  if (view === 'reports') {
    await loadReports();
    message(status, 'Fichier supprimé.');
  } else {
    await loadFiles('Fichier supprimé.');
    if (account.role === 'admin') await loadReports();
  }
}

function addIdentity(cell, user) {
  cell.textContent = user?.nom || 'Compte indisponible';
  if (user?.email) {
    const email = document.createElement('small');
    email.textContent = user.email;
    cell.append(email);
  }
}

function reportRow(report) {
  const row = document.createElement('tr');
  row.insertCell().textContent = report.file?.filename ?? 'Fichier supprimé';
  addIdentity(row.insertCell(), report.owner);
  addIdentity(row.insertCell(), report.reporter);
  row.insertCell().textContent = reportReasons[report.reason];
  row.insertCell().textContent = dateFormat.format(new Date(report.createdAt));
  const badge = document.createElement('span');
  badge.className = 'visibility';
  badge.dataset.reportStatus = report.status;
  badge.textContent = reportStatuses[report.status];
  row.insertCell().append(badge);

  const actions = document.createElement('div');
  actions.className = 'actions';
  if (report.file) appendAction(actions, 'download', 'Télécharger pour vérifier', () => download(report.file, false));
  if (report.status === 'pending') {
    appendAction(actions, 'dismiss', 'Rejeter le signalement', async () => {
      await api(`/api/reports/${report._id}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'dismissed' }),
      });
      await loadReports();
      message(status, 'Signalement rejeté.');
    });
  }
  if (report.file) appendAction(actions, 'trash', 'Supprimer le fichier', () => removeFile(report.file));
  const cell = row.insertCell();
  if (actions.childElementCount) cell.append(actions);
  else cell.textContent = '—';
  return row;
}

async function loadReports() {
  const revision = ++reportsRequest;
  const state = element('reports-state');
  try {
    const reports = await (await api('/api/reports')).json();
    if (revision !== reportsRequest) return;
    element('pending-reports').textContent = numberFormat.format(
      reports.filter((report) => report.status === 'pending').length
    );
    const content = document.createDocumentFragment();
    for (const report of reports) content.append(reportRow(report));
    element('report-rows').replaceChildren(content);
    element('reports-scroll').hidden = !reports.length;
    message(state, reports.length ? '' : 'Aucun signalement.');
  } catch (error) {
    if (revision !== reportsRequest || leaving) return;
    element('pending-reports').textContent = '—';
    element('reports-scroll').hidden = true;
    message(state, error.message, true);
  }
}

function fileRow(file) {
  const row = document.createElement('tr');
  row.insertCell().textContent = file.filename;
  if (account.role === 'admin') {
    const owner = row.insertCell();
    owner.textContent = file.owner?.nom || 'Propriétaire introuvable';
    if (file.owner?.email) {
      const email = document.createElement('small');
      email.textContent = file.owner.email;
      owner.append(email);
    }
  }
  row.insertCell().textContent = sizeLabel(file.length);
  const date = document.createElement('time');
  date.dateTime = file.uploadDate;
  date.textContent = dateFormat.format(new Date(file.uploadDate));
  row.insertCell().append(date);

  if (view !== 'public') {
    const visibility = document.createElement('span');
    visibility.className = 'visibility';
    visibility.dataset.public = String(isPublic(file));
    visibility.textContent = isPublic(file) ? 'Public' : 'Privé';
    row.insertCell().append(visibility);
  }

  const downloads = document.createElement('span');
  downloads.className = 'download-count';
  downloads.append(actionIcon('download'), numberFormat.format(file.metadata?.downloadCount ?? 0));
  row.insertCell().append(downloads);

  const actions = document.createElement('div');
  actions.className = 'actions';
  appendAction(actions, 'download', 'Télécharger', () => download(file));
  if (account.role !== 'admin' && isPublic(file) && file.shareUrl) {
    appendAction(actions, 'link', 'Copier le lien', () => copyLink(file));
  }
  if (view === 'public' && isPublic(file) && !isOwner(file)) {
    const reported = reportedFiles.has(file._id);
    const flag = appendAction(actions, 'flag', reported ? 'Déjà signalé' : 'Signaler', () => {
      reportTarget = file._id;
      reportForm.reset();
      element('report-filename').textContent = file.filename;
      message(element('report-feedback'));
      reportDialog.showModal();
    });
    flag.disabled = reported;
  }
  if (account.role === 'admin' || (view === 'own' && isOwner(file))) {
    if (account.role === 'user') {
      appendAction(actions, 'pencil', 'Renommer', () => {
        renameTarget = file;
        renameInput.value = file.filename;
        message(renameStatus);
        renameDialog.showModal();
      });
    }
    const publicFile = isPublic(file);
    appendAction(actions, publicFile ? 'lock' : 'globe', publicFile ? 'Rendre privé' : 'Rendre public',
      () => changeVisibility(file));
    appendAction(actions, 'trash', 'Supprimer', () => removeFile(file));
  }
  row.insertCell().append(actions);
  return row;
}

function render() {
  const publicCount = files.filter(isPublic).length;
  element('total').textContent = loaded ? numberFormat.format(files.length) : '—';
  element('public-count').textContent = loaded ? numberFormat.format(publicCount) : '—';
  element('private-count').textContent = loaded ? numberFormat.format(files.length - publicCount) : '—';
  element('total-size').textContent = loaded
    ? sizeLabel(files.reduce((sum, file) => sum + file.length, 0)) : '—';

  const term = search.value.trim().toLocaleLowerCase('fr');
  const selected = files.filter((file) =>
    [file.filename, file.owner?.nom, file.owner?.email]
      .some((value) => value?.toLocaleLowerCase('fr').includes(term)));
  const content = document.createDocumentFragment();
  for (const file of selected) content.append(fileRow(file));
  rows.replaceChildren(content);
  element('table-scroll').hidden = !selected.length;
  element('empty').hidden = Boolean(selected.length);
  element('empty').textContent = loading ? 'Chargement des fichiers…'
    : !loaded ? 'Liste indisponible.'
    : term ? 'Aucun fichier ne correspond à cette recherche.'
    : view === 'public' ? 'Aucun fichier public.' : 'Aucun fichier à afficher.';
}

async function loadFiles(success = '', downloadedFile = null) {
  if (view === 'reports') return;
  const request = ++listRequest;
  const endpoint = view === 'all' ? '/api/files' : `/api/files?scope=${view}`;
  loading = true;
  message(status, 'Chargement des fichiers…');
  render();
  try {
    let result = await (await api(endpoint)).json();
    // La réception des octets peut précéder l’écriture du compteur côté serveur.
    for (let attempt = 0; downloadedFile && attempt < 4; attempt += 1) {
      const updated = result.find((file) => file._id === downloadedFile._id);
      if (!updated || updated.metadata.downloadCount > (downloadedFile.metadata.downloadCount ?? 0)) break;
      await new Promise((resolve) => setTimeout(resolve, 120 * (attempt + 1)));
      if (request !== listRequest) return;
      result = await (await api(endpoint)).json();
    }
    if (request !== listRequest) return;
    files = result;
    loaded = true;
    message(status, success);
  } catch (error) {
    if (request !== listRequest) return;
    loaded = false;
    files = [];
    if (!leaving) message(status, error.message, true);
  } finally {
    if (request === listRequest) {
      loading = false;
      render();
    }
  }
}

function selectView(selected) {
  const changed = view !== selected;
  view = selected;
  const isPublicView = view === 'public';
  const isReportsView = view === 'reports';
  element('file-stats').hidden = isPublicView || isReportsView;
  element('file-list').hidden = isReportsView;
  element('file-list').classList.toggle('public-list', isPublicView);
  element('table-title').hidden = isPublicView;
  element('visibility-heading').hidden = isPublicView;
  element('reports-list').hidden = !isReportsView;
  element('import').hidden = account.role !== 'user' || view !== 'own';
  for (const button of navigation.querySelectorAll('button[data-view]')) {
    if (button.dataset.view === view) {
      button.setAttribute('aria-current', 'page');
      element('title').textContent = isReportsView ? 'Signalements' : button.textContent;
    } else {
      button.removeAttribute('aria-current');
    }
  }
  search.value = '';
  if (isReportsView) {
    // Invalider une requête de fichiers encore en cours quand on quitte sa vue.
    listRequest += 1;
    loading = false;
    message(status);
    loadReports();
    return;
  }
  if (changed) {
    files = [];
    loaded = false;
    loadFiles();
    return;
  }
  render();
  if (!loaded && !loading) loadFiles();
}

function upload(data) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/files');
    xhr.responseType = 'json';
    xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    xhr.upload.addEventListener('progress', (event) => {
      if (!event.lengthComputable) return;
      const percent = Math.round(100 * event.loaded / event.total);
      uploadProgress.value = percent;
      if (percent === 100) message(uploadStatus, 'Enregistrement dans ShareGuard…');
    });
    xhr.addEventListener('load', () => {
      if (xhr.status === 401) leave('expired');
      if (xhr.status === 201) resolve();
      else reject(new Error(xhr.response?.message || 'L’import a échoué.'));
    });
    xhr.addEventListener('error', () => reject(new Error('Connexion interrompue pendant l’import.')));
    xhr.send(data);
  });
}

element('logout').addEventListener('click', () => leave('logout'));
cancelReport.addEventListener('click', () => reportDialog.close());
reportDialog.addEventListener('cancel', (event) => {
  if (submitReport.disabled) event.preventDefault();
});
reportForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!reportTarget || submitReport.disabled) return;
  submitReport.disabled = cancelReport.disabled = true;
  try {
    await api('/api/reports', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileId: reportTarget, reason: element('report-reason').value }),
    });
    reportedFiles.add(reportTarget);
    reportDialog.close();
    render();
    message(status, 'Signalement envoyé.');
  } catch (error) {
    if (error.status === 409) {
      reportedFiles.add(reportTarget);
      reportDialog.close();
      render();
      message(status, error.message, true);
    } else if (!leaving) {
      message(element('report-feedback'), error.message, true);
    }
  } finally {
    submitReport.disabled = cancelReport.disabled = false;
  }
});
cancelRename.addEventListener('click', () => renameDialog.close());
renameDialog.addEventListener('cancel', (event) => {
  if (submitRename.disabled) event.preventDefault();
});
element('rename-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!renameTarget || submitRename.disabled) return;
  const filename = renameInput.value.trim();
  if (!filename) {
    message(renameStatus, 'Renseignez un nom de fichier.', true);
    renameInput.focus();
    return;
  }

  const id = renameTarget._id;
  submitRename.disabled = cancelRename.disabled = true;
  message(renameStatus, 'Enregistrement…');
  try {
    const response = await api(`/api/files/${id}/rename`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename }),
    });
    const updated = await response.json();
    files = files.map((file) => file._id === id ? { ...file, filename: updated.filename } : file);
    renameDialog.close();
    render();
    message(status, 'Fichier renommé.');
  } catch (error) {
    if (!leaving) message(renameStatus, error.message, true);
  } finally {
    submitRename.disabled = cancelRename.disabled = false;
  }
});
search.addEventListener('input', render);
navigation.addEventListener('click', (event) => {
  const button = event.target.closest('button[data-view]');
  if (button && !button.hidden) selectView(button.dataset.view);
});
element('import').addEventListener('click', () => {
  if (account?.role !== 'user' || view !== 'own') return;
  uploadForm.reset();
  message(uploadStatus);
  uploadProgress.hidden = true;
  uploadDialog.showModal();
});
cancelImport.addEventListener('click', () => uploadDialog.close());
uploadDialog.addEventListener('cancel', (event) => {
  if (uploading) event.preventDefault();
});
uploadForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (uploading || account?.role !== 'user' || view !== 'own' || !checkSession()) return;
  uploading = uploadButton.disabled = cancelImport.disabled = true;
  uploadProgress.hidden = false;
  uploadProgress.removeAttribute('value');
  message(uploadStatus, 'Transfert en cours…');
  try {
    await upload(new FormData(uploadForm));
    uploadDialog.close();
    if (view !== 'own') selectView('own');
    await loadFiles('Fichier importé.');
  } catch (error) {
    if (!leaving) message(uploadStatus, error.message, true);
  } finally {
    uploading = uploadButton.disabled = cancelImport.disabled = false;
    uploadProgress.hidden = true;
  }
});

async function start() {
  if (!checkSession()) return;
  setTimeout(checkSession, expiry - Date.now());
  window.addEventListener('focus', checkSession);
  window.addEventListener('pageshow', checkSession);
  document.addEventListener('visibilitychange', checkSession);
  try {
    account = await (await api('/api/auth/me')).json();
    const isAdmin = account.role === 'admin';
    document.title = `${isAdmin ? 'Administration' : 'Mes fichiers'} · ShareGuard`;
    history.replaceState(null, '', isAdmin ? '/dashboard.html#administration' : '/dashboard.html');
    element('account').textContent = isAdmin
      ? `${account.nom} · ${account.email}` : account.nom;
    element('total-label').textContent = 'Total des fichiers';
    element('owner-heading').hidden = !isAdmin;
    for (const button of navigation.querySelectorAll('button[data-view]')) {
      button.hidden = isAdmin !== ['all', 'reports'].includes(button.dataset.view);
    }
    element('workspace').hidden = navigation.hidden = false;
    selectView(isAdmin ? 'all' : 'own');
    if (isAdmin) loadReports();
  } catch (error) {
    if (!leaving) message(status, error.message, true);
  }
}

start();
