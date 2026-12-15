import { apiRequest } from './modules/api.js';
import { showToast } from './modules/ui-helpers.js';
import { createPageHistoryManager } from '/shared/page-history.mjs';
import { resolveBoardDeleteAction } from '/shared/panel-layers.mjs';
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
  selectedArtworkTarget: null,
  projectFilter: 'all',
  boardZoom: 0.3,
  boardMode: 'resize',
  fixedGap: true,
  chatContextMediaId: null,
  chatPreferI2i: false,
  docks: {
    media: true,
    bubbles: true,
    chat: true,
  },
  mediaTab: 'all',
  rightTab: 'chat',
};

const mainEl = document.getElementById('app-main');
const historyManager = createPageHistoryManager({ maxEntries: 40 });

let boardDeleteInFlight = false;
let historyOpInFlight = false;

// The keyboard should never trigger a board shortcut while the person is
// typing in a field, nor while an interactive control has focus (Enter would
// otherwise activate the control and delete the selected panel).
const isTextEntryTarget = (target) => {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target.getAttribute('role') === 'button') return true;
  return ['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON', 'A'].includes(target.tagName);
};

// Undo/Redo (Ctrl+Z / Ctrl+Y) only defers to native editing inside text controls,
// so pressing Ctrl+Z right after clicking a toolbar button still undoes the board edit.
const isTextInputTarget = (target) => {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  return ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);
};

// Suppr / Entrée sur une case ou une bulle sélectionnée la supprime, comme le
// bouton « Supprimer » et l'entrée du menu contextuel. Ignoré quand une modale
// ou un menu contextuel est ouvert, ou quand le focus clavier est dans un champ.
const isBoardDeleteKey = (key) => key === 'Delete' || key === 'Enter' || key === 'Return';

function syncActivePageHistory({ record = true } = {}) {
  if (!state.workspace || !state.activePageId) return;
  if (record) {
    historyManager.initOrSync(state.workspace, state.activePageId);
  } else {
    historyManager.syncWithoutRecording(state.workspace, state.activePageId);
  }
}

async function deleteSelectedBoardItem() {
  if (boardDeleteInFlight) return;
  const panelId = state.selectedPanelId;
  const bubbleId = state.selectedBubbleId;
  const layerId = state.selectedLayerId;
  if (!panelId && !bubbleId) return;
  const panel = panelId ? state.workspace?.panels?.find((p) => p.id === panelId) || null : null;
  const deleteAction = resolveBoardDeleteAction({
    panel,
    bubbleId,
    layerId,
    selectedArtworkTarget: state.selectedArtworkTarget,
    boardMode: state.boardMode,
  });
  if (deleteAction === 'noop') {
    if (panel && !panel.mediaId && (state.selectedArtworkTarget === 'base' || state.boardMode === 'move')) {
      state.selectedArtworkTarget = null;
      showToast('Aucun média à retirer de cette case.');
    }
    return;
  }
  boardDeleteInFlight = true;
  const pageId = state.activePageId;
  try {
    if (deleteAction === 'remove-layer') {
      // A compositing layer is selected: remove just that layer, keep the panel.
      const nextLayers = (panel?.imageLayers || []).filter((l) => l.id !== layerId);
      await apiRequest('PATCH', `/api/panels/${encodeURIComponent(panelId)}`, {
        imageLayers: nextLayers,
      });
      state.selectedLayerId = null;
      state.selectedArtworkTarget = null;
    } else if (deleteAction === 'clear-base-media') {
      // The panel's background media is selected/targeted: detach it from the
      // panel without deleting the panel itself or the media from the library.
      await apiRequest('PATCH', `/api/panels/${encodeURIComponent(panelId)}`, {
        mediaId: null,
        imageZoom: 1,
        imageOffsetX: 0,
        imageOffsetY: 0,
      });
      state.selectedArtworkTarget = null;
      showToast('Image de fond retirée de la case (conservée dans la bibliothèque).');
    } else if (deleteAction === 'delete-panel') {
      await apiRequest('DELETE', `/api/panels/${encodeURIComponent(panelId)}`);
      state.selectedPanelId = null;
      state.selectedLayerId = null;
      state.selectedArtworkTarget = null;
    } else if (deleteAction === 'delete-bubble') {
      await apiRequest('DELETE', `/api/bubbles/${encodeURIComponent(bubbleId)}`);
      state.selectedBubbleId = null;
      state.selectedLayerId = null;
      state.selectedArtworkTarget = null;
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
    if (state.boardMode === 'resize') {
      state.selectedArtworkTarget = null;
    } else if (state.selectedPanelId && !state.selectedLayerId) {
      const panel = state.workspace?.panels?.find((p) => p.id === state.selectedPanelId);
      state.selectedArtworkTarget = panel?.mediaId ? 'base' : null;
    }
    renderCurrentView();
  },

  setFixedGap(val) {
    state.fixedGap = Boolean(val);
    renderCurrentView();
  },

  openChatWithMedia(mediaId, panelId = null, { i2i = true } = {}) {
    state.chatContextMediaId = mediaId || null;
    state.chatPreferI2i = Boolean(i2i && mediaId);
    if (panelId) state.selectedPanelId = panelId;
    state.docks.chat = true;
    state.rightTab = 'chat';
    renderCurrentView();
    setTimeout(() => {
      document.getElementById('chat-prompt-input')?.focus();
    }, 20);
  },

  setChatPreferI2i(val) {
    state.chatPreferI2i = Boolean(val && state.chatContextMediaId);
  },

  clearChatContextMedia() {
    state.chatContextMediaId = null;
    state.chatPreferI2i = false;
    renderCurrentView();
  },

  canUndo() {
    return Boolean(state.activePageId && historyManager.canUndo(state.activePageId));
  },

  canRedo() {
    return Boolean(state.activePageId && historyManager.canRedo(state.activePageId));
  },

  async undo() {
    if (historyOpInFlight || !state.workspace || !state.activePageId) return;
    const pageId = state.activePageId;
    const prevSnap = historyManager.stepUndo(pageId);
    if (!prevSnap) return;
    historyOpInFlight = true;
    try {
      await apiRequest('POST', `/api/pages/${encodeURIComponent(pageId)}/restore-snapshot`, prevSnap);
      const ws = await apiRequest(
        'GET',
        `/api/projects/${encodeURIComponent(state.workspace.project.id)}`
      );
      state.workspace = ws;
      if (state.selectedPanelId && !ws.panels.some((p) => p.id === state.selectedPanelId)) {
        state.selectedPanelId = null;
        state.selectedLayerId = null;
        state.selectedArtworkTarget = null;
      } else if (state.selectedArtworkTarget === 'base') {
        const restoredPanel = ws.panels.find((p) => p.id === state.selectedPanelId);
        if (!restoredPanel?.mediaId) state.selectedArtworkTarget = null;
      }
      if (state.selectedBubbleId && !ws.bubbles.some((b) => b.id === state.selectedBubbleId)) {
        state.selectedBubbleId = null;
      }
      syncActivePageHistory({ record: false });
      await renderCurrentView();
      showToast('Modification annulée.');
    } catch (err) {
      historyManager.stepRedo(pageId);
      showToast(err.message, 'error');
    } finally {
      historyOpInFlight = false;
    }
  },

  async redo() {
    if (historyOpInFlight || !state.workspace || !state.activePageId) return;
    const pageId = state.activePageId;
    const nextSnap = historyManager.stepRedo(pageId);
    if (!nextSnap) return;
    historyOpInFlight = true;
    try {
      await apiRequest('POST', `/api/pages/${encodeURIComponent(pageId)}/restore-snapshot`, nextSnap);
      const ws = await apiRequest(
        'GET',
        `/api/projects/${encodeURIComponent(state.workspace.project.id)}`
      );
      state.workspace = ws;
      if (state.selectedPanelId && !ws.panels.some((p) => p.id === state.selectedPanelId)) {
        state.selectedPanelId = null;
        state.selectedLayerId = null;
        state.selectedArtworkTarget = null;
      } else if (state.selectedArtworkTarget === 'base') {
        const restoredPanel = ws.panels.find((p) => p.id === state.selectedPanelId);
        if (!restoredPanel?.mediaId) state.selectedArtworkTarget = null;
      }
      if (state.selectedBubbleId && !ws.bubbles.some((b) => b.id === state.selectedBubbleId)) {
        state.selectedBubbleId = null;
      }
      syncActivePageHistory({ record: false });
      await renderCurrentView();
      showToast('Modification rétablie.');
    } catch (err) {
      historyManager.stepUndo(pageId);
      showToast(err.message, 'error');
    } finally {
      historyOpInFlight = false;
    }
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
    state.selectedArtworkTarget = null;
    syncActivePageHistory({ record: false });
    renderCurrentView();
  },

  selectPanel(panelId, rerender = true) {
    state.selectedPanelId = panelId;
    state.selectedBubbleId = null;
    state.selectedLayerId = null;
    state.selectedArtworkTarget = null;
    if (rerender) renderCurrentView();
  },

  selectBaseArtwork(panelId, rerender = true) {
    state.selectedPanelId = panelId;
    state.selectedBubbleId = null;
    state.selectedLayerId = null;
    state.selectedArtworkTarget = 'base';
    if (rerender) renderCurrentView();
  },

  selectLayer(layerId, rerender = true) {
    state.selectedLayerId = layerId;
    state.selectedArtworkTarget = null;
    if (rerender) renderCurrentView();
  },

  selectBubble(bubbleId, rerender = true) {
    state.selectedBubbleId = bubbleId;
    state.selectedPanelId = null;
    state.selectedLayerId = null;
    state.selectedArtworkTarget = null;
    if (rerender) renderCurrentView();
  },

  clearSelection() {
    state.selectedPanelId = null;
    state.selectedBubbleId = null;
    state.selectedLayerId = null;
    state.selectedArtworkTarget = null;
    renderCurrentView();
  },

  async openProject(projectId, nextView = 'board') {
    try {
      const ws = await apiRequest('GET', `/api/projects/${encodeURIComponent(projectId)}`);
      historyManager.clear();
      state.workspace = ws;
      state.activePageId = ws.pages[0]?.id || null;
      state.selectedPanelId = null;
      state.selectedBubbleId = null;
      state.selectedLayerId = null;
      state.selectedArtworkTarget = null;
      state.chatContextMediaId = null;
      state.chatPreferI2i = false;
      state.view = nextView;
      syncActivePageHistory({ record: false });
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
      state.selectedArtworkTarget = null;
      state.view = 'export';
      syncActivePageHistory({ record: false });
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
      syncActivePageHistory({ record: true });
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
      historyManager.clear();
      state.workspace = null;
      state.activePageId = null;
      state.view = 'projects';
    }
    await renderCurrentView();
  },

  async onProjectCreated(workspace) {
    const res = await apiRequest('GET', '/api/projects');
    state.projects = res.projects;
    historyManager.clear();
    state.workspace = workspace;
    state.activePageId = workspace.pages[0]?.id || null;
    state.selectedPanelId = null;
    state.selectedBubbleId = null;
    state.selectedLayerId = null;
    state.selectedArtworkTarget = null;
    state.chatContextMediaId = null;
    state.chatPreferI2i = false;
    state.view = 'board';
    syncActivePageHistory({ record: false });
    await renderCurrentView();
    window.scrollTo(0, 0);
  },
};

// Un seul listener global pour toute la vie de l'app : le renderer est
// re-rendu à chaque action, on ne peut donc pas attacher ce raccourci au DOM
// de l'atelier (il fuiterait à chaque re-rendu).
window.addEventListener('keydown', (e) => {
  if (state.view !== 'board' || !state.workspace) return;
  const modalRoot = document.getElementById('modal-root');
  if (modalRoot && !modalRoot.hidden) return;

  if ((e.ctrlKey || e.metaKey) && !e.altKey) {
    const lower = String(e.key || '').toLowerCase();
    if ((lower === 'z' && !e.shiftKey) || lower === 'y' || (lower === 'z' && e.shiftKey)) {
      if (isTextInputTarget(e.target)) return;
      e.preventDefault();
      if (lower === 'z' && !e.shiftKey) {
        actions.undo();
      } else {
        actions.redo();
      }
      return;
    }
  }

  if (!state.selectedPanelId && !state.selectedBubbleId) return;
  if (!isBoardDeleteKey(e.key)) return;
  if (isTextEntryTarget(e.target)) return;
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
      syncActivePageHistory({ record: false });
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
