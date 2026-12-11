export function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function showToast(message, type = 'info') {
  const root = document.getElementById('toast-root');
  if (!root) return;
  const el = document.createElement('div');
  el.className = `toast ${type === 'error' ? 'is-error' : type === 'success' ? 'is-success' : ''}`;
  el.textContent = message;
  root.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, 4200);
}

export function openModal({ title, bodyHtml, onMount }) {
  const backdrop = document.getElementById('modal-root');
  if (!backdrop) return () => {};

  backdrop.innerHTML = `
    <div class="modal-dialog" role="dialog" aria-modal="true" aria-label="${escapeHtml(title)}">
      <div class="modal-header">
        <h2>${escapeHtml(title)}</h2>
        <button type="button" class="btn btn-ghost btn-sm" data-modal-close aria-label="Fermer la fenêtre">Fermer</button>
      </div>
      <div class="modal-body">${bodyHtml}</div>
    </div>
  `;
  backdrop.hidden = false;

  const close = () => {
    backdrop.hidden = true;
    backdrop.innerHTML = '';
    window.removeEventListener('keydown', onKeyDown);
  };

  const onKeyDown = (e) => {
    if (e.key === 'Escape') close();
  };

  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) close();
  });
  backdrop.querySelector('[data-modal-close]')?.addEventListener('click', close);
  window.addEventListener('keydown', onKeyDown);

  if (typeof onMount === 'function') {
    onMount(backdrop.querySelector('.modal-dialog'), close);
  }

  return close;
}
