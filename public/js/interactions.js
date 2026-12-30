const icons = {
  success: 'M20 6 9 17l-5-5',
  error: 'M12 8v4m0 4h.01M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0Z',
  info: 'M12 11v5m0-8h.01M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0Z',
  trash: 'M3 6h18M9 6V3h6v3M6 6l1 14h10l1-14m-8 4v6m4-6v6',
  logout: 'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4m7 14 5-5-5-5m5 5H9',
};

function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  path.setAttribute('d', icons[name]);
  svg.append(path);
  return svg;
}

export function toast(type, title, message, { position = 'center', variant = 'banner' } = {}) {
  const isCard = variant === 'success-card';
  const stackId = isCard ? 'toast-stack-success-card' : `toast-stack-${position}`;
  let stack = document.getElementById(stackId);
  if (!stack) {
    stack = document.createElement('div');
    stack.id = stackId;
    stack.className = 'sg-toast-stack';
    stack.dataset.position = isCard ? 'center' : position;
    document.body.append(stack);
  }

  const lifetime = isCard ? 2000 : type === 'error' ? 5000 : 2600;
  const item = document.createElement('div');
  item.className = isCard ? 'sg-toast sg-toast-card' : 'sg-toast';
  item.dataset.type = type;
  item.style.setProperty('--sg-lifetime', `${lifetime}ms`);
  const body = document.createElement('div');
  body.setAttribute('role', type === 'error' ? 'alert' : 'status');
  body.setAttribute('aria-atomic', 'true');
  const heading = document.createElement('strong');
  const description = document.createElement('p');
  body.append(heading, description);
  item.append(icon(type), body);
  if (isCard) {
    stack.replaceChildren(item);
  } else {
    const progress = document.createElement('span');
    progress.className = 'sg-toast-progress';
    progress.setAttribute('aria-hidden', 'true');
    item.append(progress);
    stack.append(item);
  }
  requestAnimationFrame(() => {
    heading.textContent = title;
    description.textContent = message;
  });
  setTimeout(() => {
    item.classList.add('sg-toast-exit');
    setTimeout(() => item.remove(), 170);
  }, lifetime);
}

export function setBusy(button, busy) {
  button.disabled = busy;
  if (busy) button.setAttribute('aria-busy', 'true');
  else button.removeAttribute('aria-busy');
}

export function confirmAction({ title, message, type, confirmLabel = 'Confirmer' }) {
  if (document.querySelector('.sg-confirm[open]')) return Promise.resolve(false);
  const dialog = document.createElement('dialog');
  dialog.className = 'sg-confirm';
  dialog.setAttribute('aria-labelledby', 'sg-confirm-title');
  dialog.setAttribute('aria-describedby', 'sg-confirm-message');
  const form = document.createElement('form');
  form.method = 'dialog';
  const heading = document.createElement('h2');
  heading.id = 'sg-confirm-title';
  heading.textContent = title;
  const description = document.createElement('p');
  description.id = 'sg-confirm-message';
  description.textContent = message;
  const actions = document.createElement('div');
  actions.className = 'sg-confirm-actions';
  const cancel = document.createElement('button');
  cancel.value = 'cancel';
  cancel.autofocus = true;
  cancel.textContent = 'Annuler';
  const confirm = document.createElement('button');
  confirm.value = 'confirm';
  confirm.textContent = confirmLabel;
  actions.append(cancel, confirm);
  form.append(icon(type), heading, description, actions);
  dialog.append(form);
  document.body.append(dialog);
  dialog.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      dialog.close('cancel');
    }
  });

  return new Promise((resolve) => {
    dialog.addEventListener('close', () => {
      const accepted = dialog.returnValue === 'confirm';
      dialog.remove();
      resolve(accepted);
    }, { once: true });
    dialog.showModal();
  });
}
