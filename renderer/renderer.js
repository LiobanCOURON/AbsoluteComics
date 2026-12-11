import { apiRequest } from './modules/api.js';
import { showToast } from './modules/ui-helpers.js';
import { renderProjectsView, openNewProjectModal } from './modules/views/projects-view.js';
import { renderScriptView } from './modules/views/script-view.js';
import { renderBoardView } from './modules/views/board-view.js';
import { renderLibraryView } from './modules/views/library-view.js';
import { renderExportView } from './modules/views/export-view.js';
import { openAiSettingsModal } from './modules/modals/ai-settings-modal.js';

const state = {
  view: 'projects',
  projects: [],
  workspace: null,
  activePageId: null,
  selectedPanelId: null,
  selectedBubbleId: null,
  projectFilter: 'all',
  libraryFilter: 'all',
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

function updateNavBar() {
  const hasProject = Boolean(state.workspace);
  document.querySelectorAll('.nav-link[data-nav]').forEach((btn) => {
    const target = btn.dataset.nav;
    btn.classList.toggle('is-active', state.view === target);
    if (target !== 'projects') {
      btn.disabled = !hasProject;
    }
  });

  const btnInk = document.getElementById('btn-toggle-ink');
  const btnTone = document.getElementById('btn-toggle-tone');
  if (btnInk) {
    btnInk.hidden = !hasProject;
    btnInk.setAttribute('aria-pressed', String(Boolean(state.workspace?.project.grayscale)));
  }
  if (btnTone) {
    btnTone.hidden = !hasProject;
    btnTone.setAttribute('aria-pressed', String(Boolean(state.workspace?.project.screentone)));
  }
}

async function renderCurrentView() {
  updateNavBar();
  if (!mainEl) return;

  if (state.view === 'projects') {
    renderProjectsView(mainEl, state, actions);
  } else if (state.view === 'script') {
    renderScriptView(mainEl, state, actions);
  } else if (state.view === 'board') {
    renderBoardView(mainEl, state, actions);
  } else if (state.view === 'library') {
    renderLibraryView(mainEl, state, actions);
  } else if (state.view === 'export') {
    await renderExportView(mainEl, state);
  }
}

const actions = {
  setView(view) {
    if (view !== 'projects' && !state.workspace) {
      showToast('Ouvrez ou créez un projet pour accéder à cet onglet.');
      return;
    }
    state.view = view;
    renderCurrentView();
  },

  setProjectFilter(filter) {
    state.projectFilter = filter;
    renderCurrentView();
  },

  setLibraryFilter(filter) {
    state.libraryFilter = filter;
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
    renderCurrentView();
  },

  selectPanel(panelId, rerender = true) {
    state.selectedPanelId = panelId;
    state.selectedBubbleId = null;
    if (rerender) renderCurrentView();
  },

  selectBubble(bubbleId, rerender = true) {
    state.selectedBubbleId = bubbleId;
    state.selectedPanelId = null;
    if (rerender) renderCurrentView();
  },

  clearSelection() {
    state.selectedPanelId = null;
    state.selectedBubbleId = null;
    renderCurrentView();
  },

  async openProject(projectId, nextView = 'board') {
    try {
      const ws = await apiRequest('GET', `/api/projects/${encodeURIComponent(projectId)}`);
      state.workspace = ws;
      state.activePageId = ws.pages[0]?.id || null;
      state.selectedPanelId = null;
      state.selectedBubbleId = null;
      state.view = nextView;
      await renderCurrentView();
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
      updateNavBar();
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
    state.view = 'board';
    await renderCurrentView();
  },
};

async function init() {
  document.querySelectorAll('[data-nav]').forEach((el) => {
    el.addEventListener('click', (e) => {
      e.preventDefault();
      actions.setView(el.dataset.nav);
    });
  });

  document.getElementById('btn-new-project')?.addEventListener('click', () => {
    openNewProjectModal(actions.onProjectCreated);
  });

  document.getElementById('btn-open-generator')?.addEventListener('click', () => {
    openAiSettingsModal();
  });

  document.getElementById('btn-toggle-ink')?.addEventListener('click', async () => {
    if (!state.workspace) return;
    const nextVal = !state.workspace.project.grayscale;
    try {
      await apiRequest('PATCH', `/api/projects/${encodeURIComponent(state.workspace.project.id)}`, {
        grayscale: nextVal,
      });
      await actions.refreshWorkspace(state.activePageId);
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('btn-toggle-tone')?.addEventListener('click', async () => {
    if (!state.workspace) return;
    const nextVal = !state.workspace.project.screentone;
    try {
      await apiRequest('PATCH', `/api/projects/${encodeURIComponent(state.workspace.project.id)}`, {
        screentone: nextVal,
      });
      await actions.refreshWorkspace(state.activePageId);
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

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
