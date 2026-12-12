import { apiRequest } from './modules/api.js';
import { showToast } from './modules/ui-helpers.js';
import { renderProjectsView } from './modules/views/projects-view.js';
import { renderBoardView } from './modules/views/board-view.js';
import { renderExportView } from './modules/views/export-view.js';

const state = {
  view: 'projects',
  projects: [],
  workspace: null,
  activePageId: null,
  selectedPanelId: null,
  selectedBubbleId: null,
  selectedLayerId: null,
  projectFilter: 'all',
  boardZoom: 0.3,
  boardMode: 'resize',
  fixedGap: true,
  chatContextMediaId: null,
  docks: {
    media: true,
    bubbles: true,
    chat: true,
  },
  mediaTab: 'all',
  rightTab: 'chat',
};

const mainEl = document.getElementById('app-main');

let boardDeleteInFlight = false;

// The keyboard should never trigger a board shortcut while the person is
// typing in a field, nor while an interactive control has focus (Enter would
// otherwise activate the control and delete the selected panel).
const isTextEntryTarget = (target) => {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  return ['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON', 'A'].includes(target.tagName);
};

// Suppr / Entrée sur une case ou une bulle sélectionnée la supprime, comme le
// bouton « Supprimer » et l'entrée du menu contextuel. Ignoré quand une modale
// ou un menu contextuel est ouvert, ou quand le focus clavier est dans un champ.
const isBoardDeleteKey = (key) => key === 'Delete' || key === 'Enter' || key === 'Return';

async function deleteSelectedBoardItem() {
  if (boardDeleteInFlight) return;
  const panelId = state.selectedPanelId;
  const bubbleId = state.selectedBubbleId;
  const layerId = state.selectedLayerId;
  if (!panelId && !bubbleId) return;
  boardDeleteInFlight = true;
  const pageId = state.activePageId;
  try {
    if (panelId && layerId) {
      // A compositing layer is selected: remove just that layer, keep the panel.
      const panel = state.workspace?.panels?.find((p) => p.id === panelId);
      const nextLayers = (panel?.imageLayers || []).filter((l) => l.id !== layerId);
      await apiRequest('PATCH', `/api/panels/${encodeURIComponent(panelId)}`, {
        imageLayers: nextLayers,
      });
      state.selectedLayerId = null;
    } else if (panelId) {
      await apiRequest('DELETE', `/api/panels/${encodeURIComponent(panelId)}`);
      state.selectedPanelId = null;
    } else {
      await apiRequest('DELETE', `/api/bubbles/${encodeURIComponent(bubbleId)}`);
      state.selectedBubbleId = null;
      state.selectedLayerId = null;
    }
    await actions.refreshWorkspace(pageId);
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    boardDeleteInFlight = false;
  }
}

async function renderCurrentView() {
  if (!mainEl) return;

  if (state.view === 'board' && state.workspace) {
    renderBoardView(mainEl, state, actions);
  } else if (state.view === 'export' && state.workspace) {
    renderExportView(mainEl, state, actions);
  } else {
    state.view = 'projects';
    renderProjectsView(mainEl, state, actions);
  }
}

const actions = {
  setView(view) {
    if (view === 'board' && !state.workspace) {
      showToast('Ouvrez ou créez un projet pour accéder à l’atelier.');
      return;
    }
    state.view = view === 'board' ? 'board' : 'projects';
    renderCurrentView();
  },

  goHome() {
    state.view = 'projects';
    renderCurrentView();
    window.scrollTo(0, 0);
  },

  setProjectFilter(filter) {
    state.projectFilter = filter;
    renderCurrentView();
  },

  setBoardZoom(zoom) {
    state.boardZoom = zoom;
    renderCurrentView();
  },

  setBoardMode(mode) {
    state.boardMode = mode === 'move' ? 'move' : 'resize';
    renderCurrentView();
  },

  setFixedGap(val) {
    state.fixedGap = Boolean(val);
    renderCurrentView();
  },

  openChatWithMedia(mediaId, panelId = null) {
    state.chatContextMediaId = mediaId || null;
    if (panelId) state.selectedPanelId = panelId;
    state.docks.chat = true;
    state.rightTab = 'chat';
    renderCurrentView();
    setTimeout(() => {
      document.getElementById('chat-prompt-input')?.focus();
    }, 20);
  },

  clearChatContextMedia() {
    state.chatContextMediaId = null;
    renderCurrentView();
  },

  toggleDock(name, forceValue) {
    if (!(name in state.docks)) return;
    state.docks[name] = typeof forceValue === 'boolean' ? forceValue : !state.docks[name];
    renderCurrentView();
  },

  setMediaTab(tab) {
    state.mediaTab = tab;
    renderCurrentView();
  },

  setRightTab(tab) {
    state.rightTab = tab === 'inspector' ? 'inspector' : 'chat';
    renderCurrentView();
  },

  selectPage(pageId) {
    state.activePageId = pageId;
    state.selectedPanelId = null;
    state.selectedBubbleId = null;
    state.selectedLayerId = null;
    renderCurrentView();
  },

  selectPanel(panelId, rerender = true) {
    state.selectedPanelId = panelId;
    state.selectedBubbleId = null;
    state.selectedLayerId = null;
    if (rerender) renderCurrentView();
  },

  selectLayer(layerId, rerender = true) {
    state.selectedLayerId = layerId;
    if (rerender) renderCurrentView();
  },

  selectBubble(bubbleId, rerender = true) {
    state.selectedBubbleId = bubbleId;
    state.selectedPanelId = null;
    state.selectedLayerId = null;
    if (rerender) renderCurrentView();
  },

  clearSelection() {
    state.selectedPanelId = null;
    state.selectedBubbleId = null;
    state.selectedLayerId = null;
    renderCurrentView();
  },

  async openProject(projectId, nextView = 'board') {
    try {
      const ws = await apiRequest('GET', `/api/projects/${encodeURIComponent(projectId)}`);
      state.workspace = ws;
      state.activePageId = ws.pages[0]?.id || null;
      state.selectedPanelId = null;
      state.selectedBubbleId = null;
      state.selectedLayerId = null;
      state.view = nextView;
      await renderCurrentView();
      window.scrollTo(0, 0);
    } catch (err) {
      showToast(err.message, 'error');
    }
  },

  async openExportProject(projectId) {
    try {
      const ws = await apiRequest('GET', `/api/projects/${encodeURIComponent(projectId)}`);
      state.workspace = ws;
      state.activePageId = ws.pages[0]?.id || null;
      state.selectedPanelId = null;
      state.selectedBubbleId = null;
      state.selectedLayerId = null;
      state.view = 'export';
      await renderCurrentView();
      window.scrollTo(0, 0);
    } catch (err) {
      showToast(err.message, 'error');
    }
  },

  async refreshWorkspace(preferredPageId, rerender = true) {
    if (!state.workspace) return;
    try {
      const ws = await apiRequest(
        'GET',
        `/api/projects/${encodeURIComponent(state.workspace.project.id)}`
      );
      state.workspace = ws;
      const targetPage = preferredPageId || state.activePageId;
      const exists = ws.pages.some((p) => p.id === targetPage);
      state.activePageId = exists ? targetPage : ws.pages[0]?.id || null;
      if (rerender) {
        await renderCurrentView();
      }
    } catch (err) {
      showToast(err.message, 'error');
    }
  },

  async reloadProjects(deletedId) {
    const res = await apiRequest('GET', '/api/projects');
    state.projects = res.projects;
    if (deletedId && state.workspace?.project.id === deletedId) {
      state.workspace = null;
      state.activePageId = null;
      state.view = 'projects';
    }
    await renderCurrentView();
  },

  async onProjectCreated(workspace) {
    const res = await apiRequest('GET', '/api/projects');
    state.projects = res.projects;
    state.workspace = workspace;
    state.activePageId = workspace.pages[0]?.id || null;
    state.selectedPanelId = null;
    state.selectedBubbleId = null;
    state.selectedLayerId = null;
    state.view = 'board';
    await renderCurrentView();
    window.scrollTo(0, 0);
  },
};

// Un seul listener global pour toute la vie de l'app : le renderer est
// re-rendu à chaque action, on ne peut donc pas attacher ce raccourci au DOM
// de l'atelier (il fuiterait à chaque re-rendu).
window.addEventListener('keydown', (e) => {
  if (state.view !== 'board' || !state.workspace) return;
  if (!state.selectedPanelId && !state.selectedBubbleId) return;
  if (!isBoardDeleteKey(e.key)) return;
  if (isTextEntryTarget(e.target)) return;
  const modalRoot = document.getElementById('modal-root');
  if (modalRoot && !modalRoot.hidden) return;
  if (document.querySelector('.ac-context-menu')) return;
  e.preventDefault();
  deleteSelectedBoardItem();
});

async function init() {
  try {
    const res = await apiRequest('GET', '/api/projects');
    state.projects = res.projects || [];
    if (state.projects.length > 0) {
      const ws = await apiRequest(
        'GET',
        `/api/projects/${encodeURIComponent(state.projects[0].id)}`
      );
      state.workspace = ws;
      state.activePageId = ws.pages[0]?.id || null;
    }

    const params = new URLSearchParams(window.location.search);
    if (params.get('autostart') === '1' && state.workspace) {
      state.view = 'board';
    }

    await renderCurrentView();
  } catch (err) {
    if (mainEl) {
      mainEl.innerHTML = `<div class="empty-state-box"><p>Erreur au chargement : ${err.message}</p></div>`;
    }
  }
}

init();
