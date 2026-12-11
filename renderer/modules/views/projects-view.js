import { getFormatPreset } from '/shared/formats.mjs';
import { apiRequest, resolveMediaUrl } from '../api.js';
import { escapeHtml, openModal, showToast } from '../ui-helpers.js';
import { openAiSettingsModal } from '../modals/ai-settings-modal.js';

export function openNewProjectModal(onCreated) {
  openModal({
    title: 'Nouveau projet',
    bodyHtml: `
      <form id="new-project-form" style="display:flex;flex-direction:column;gap:14px;">
        <fieldset class="format-choice">
          <legend>Choisir le format</legend>
          <div class="format-choice-grid">
            <label class="format-choice-card">
              <input type="radio" name="new-project-format" value="bd" checked />
              <span class="format-choice-name">BD</span>
              <span class="format-choice-desc">Franco-belge · lecture de gauche à droite</span>
            </label>
            <label class="format-choice-card">
              <input type="radio" name="new-project-format" value="manga" />
              <span class="format-choice-name">Manga</span>
              <span class="format-choice-desc">Lecture de droite à gauche · noir &amp; blanc</span>
            </label>
            <label class="format-choice-card">
              <input type="radio" name="new-project-format" value="webtoon" />
              <span class="format-choice-name">Webtoon</span>
              <span class="format-choice-desc">Bandeau vertical défilant</span>
            </label>
          </div>
        </fieldset>

        <div class="field">
          <label for="new-project-title">Titre de l'œuvre</label>
          <input id="new-project-title" class="input" type="text" required placeholder="Ex. Les Chroniques de Brume" />
        </div>

        <div class="field">
          <label for="new-project-template">Gabarit de la première planche</label>
          <select id="new-project-template" class="select">
            <option value="grid_2x2">Grille 2×2 (4 cases)</option>
            <option value="grid_3x2">Gaufrier 3×2 (6 cases)</option>
            <option value="hero_top">Panoramique + 2 cases (3 cases)</option>
            <option value="strips_3">3 bandes horizontales</option>
            <option value="manga_dynamic">Dynamique asymétrique (5 cases)</option>
            <option value="webtoon_scroll">Bandeau Webtoon vertical (4 cases)</option>
          </select>
        </div>

        <div class="field">
          <label for="new-project-synopsis">Synopsis ou note d'intention (optionnel)</label>
          <textarea id="new-project-synopsis" class="textarea" rows="3" placeholder="Résumé de l'univers, personnages principaux, ambiance graphique…"></textarea>
        </div>

        <div class="modal-footer">
          <button type="button" class="btn" data-modal-cancel>Annuler</button>
          <button type="submit" class="btn btn-primary">Créer</button>
        </div>
      </form>
    `,
    onMount(dialog, close) {
      dialog.querySelector('[data-modal-cancel]')?.addEventListener('click', close);
      const formatInputs = dialog.querySelectorAll('input[name="new-project-format"]');
      const tplSelect = dialog.querySelector('#new-project-template');
      const selectedFormat = () =>
        dialog.querySelector('input[name="new-project-format"]:checked')?.value || 'bd';

      const syncTemplate = () => {
        const format = selectedFormat();
        if (format === 'webtoon') tplSelect.value = 'webtoon_scroll';
        else if (format === 'manga') tplSelect.value = 'manga_dynamic';
        else tplSelect.value = 'grid_2x2';
      };
      formatInputs.forEach((input) => input.addEventListener('change', syncTemplate));

      dialog.querySelector('#new-project-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const title = dialog.querySelector('#new-project-title').value.trim();
        if (!title) return;
        try {
          const workspace = await apiRequest('POST', '/api/projects', {
            title,
            format: selectedFormat(),
            templateId: tplSelect.value,
            synopsis: dialog.querySelector('#new-project-synopsis').value,
          });
          close();
          showToast(`Projet « ${workspace.project.title} » créé.`, 'success');
          onCreated(workspace);
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    },
  });
}

export function renderProjectsView(container, state, actions) {
  const filter = state.projectFilter || 'all';
  const filtered =
    filter === 'all'
      ? state.projects
      : state.projects.filter((p) => p.format === filter);

  const cardsHtml =
    filtered.length === 0
      ? `
        <div class="empty-state-box">
          <p>Aucun projet dans cette catégorie pour le moment.</p>
          <button type="button" class="btn btn-primary" id="btn-empty-create">Créer un projet</button>
        </div>
      `
      : `<div class="projects-grid">
          ${filtered
            .map((prj) => {
              const preset = getFormatPreset(prj.format);
              const dirLabel =
                prj.readingDirection === 'rtl'
                  ? 'Droite à gauche'
                  : prj.readingDirection === 'ttb'
                  ? 'Défilement vertical'
                  : 'Gauche à droite';
              const coverUrl = prj.coverPath ? resolveMediaUrl(prj.coverPath) : '';
              const modifiedLabel = prj.updatedAt
                ? new Intl.DateTimeFormat('fr-FR', {
                    day: '2-digit',
                    month: 'short',
                    year: 'numeric',
                  }).format(new Date(prj.updatedAt))
                : '—';

              return `
                <article class="project-card" data-project-id="${escapeHtml(prj.id)}" tabindex="0" role="button" aria-label="Ouvrir ${escapeHtml(prj.title)} dans l'atelier">
                  <div class="project-cover">
                    ${
                      coverUrl
                        ? `<img src="${escapeHtml(coverUrl)}" alt="Couverture de ${escapeHtml(prj.title)}" />`
                        : `<div class="cover-fallback">
                            <strong style="font-family:var(--font-display);font-size:18px;color:var(--ink-primary);">${escapeHtml(prj.title)}</strong>
                            <span>${escapeHtml(preset.shortLabel)}</span>
                           </div>`
                    }
                    <button type="button" class="project-delete-icon" data-delete-project="${escapeHtml(prj.id)}" aria-label="Supprimer le projet ${escapeHtml(prj.title)}" title="Supprimer le projet">
                      <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M4 7h16M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2m-8 0l1 13h8l1-13" /></svg>
                    </button>
                  </div>
                  <div class="project-body">
                    <div class="project-card-fields">
                      <div class="project-card-field">
                        <span class="card-field-label">Titre</span>
                        <h2 class="project-title">${escapeHtml(prj.title)}</h2>
                      </div>
                      <div class="project-card-field is-right">
                        <span class="card-field-label">Dernière modification le :</span>
                        <span class="card-date tabular">${escapeHtml(modifiedLabel)}</span>
                      </div>
                    </div>
                    <p class="project-card-submeta">
                      <span>${escapeHtml(preset.shortLabel)}</span>
                      <span class="meta-sep" aria-hidden="true">·</span>
                      <span>${escapeHtml(dirLabel)}</span>
                      <span class="meta-sep" aria-hidden="true">·</span>
                      <span class="tabular">${prj.pageCount} planche${prj.pageCount > 1 ? 's' : ''}</span>
                    </p>
                  </div>
                </article>
              `;
            })
            .join('')}
        </div>`;

  const latestProject = state.projects[0] || null;
  const hasProjects = state.projects.length > 0;

  container.innerHTML = `
    <div class="projects-screen">
      <header class="home-dashboard-head">
        <div class="home-icon-actions">
          <button type="button" class="home-icon-btn" id="btn-home-profile" aria-label="Profil local" title="Profil local">
            <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="8" r="3.6" /><path d="M4.5 20c1.4-3.6 4.2-5.4 7.5-5.4s6.1 1.8 7.5 5.4" /></svg>
          </button>
          <button type="button" class="home-icon-btn" id="btn-open-ai-settings" aria-label="Paramètres IA" title="Paramètres IA">
            <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3.2" /><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" /></svg>
          </button>
        </div>
        <button type="button" class="brand-lockup home-brand" data-go-home aria-label="Retour au menu principal">
          <svg class="home-brand-icon" viewBox="0 0 64 64" width="58" height="58" fill="none" aria-hidden="true">
            <rect x="9" y="17" width="30" height="40" rx="3" fill="#f3ead8" stroke="#2b2620" stroke-width="2.2" stroke-linejoin="round" />
            <rect x="16" y="10" width="30" height="40" rx="3" fill="#fcf9f2" stroke="#2b2620" stroke-width="2.2" stroke-linejoin="round" />
            <rect x="21" y="16" width="9" height="8" fill="#fcf9f2" stroke="#2b2620" stroke-width="1.8" />
            <rect x="33" y="16" width="9" height="8" fill="#fcf9f2" stroke="#2b2620" stroke-width="1.8" />
            <path d="M21 31h20M21 37h14M21 43h17" stroke="#8a8175" stroke-width="1.9" stroke-linecap="round" />
            <path d="M54 5l5 3-16 20-8 2 2-8z" fill="#f3e7cf" stroke="#2b2620" stroke-width="2" stroke-linejoin="round" />
            <path d="M39 26l3 3-6 4z" fill="#2b2620" />
          </svg>
          <span class="home-brand-text">
            <span class="brand-wordmark home-wordmark">AbsoluteComics</span>
            <span class="home-tagline">AI comic creator</span>
          </span>
        </button>
      </header>

      <div class="projects-page">
        <nav class="home-actions" aria-label="Actions principales">
          <button type="button" class="dash-btn" id="btn-home-continue" ${hasProjects ? '' : 'disabled'}>
            <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" aria-hidden="true"><path d="M8.5 5.5v13l11-6.5z" /></svg>
            Continuer
          </button>
          <button type="button" class="dash-btn is-primary" id="btn-hero-new-project">
            <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
            Nouveau
          </button>
          <button type="button" class="dash-btn" id="btn-home-export" ${hasProjects ? '' : 'disabled'}>
            <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 4h6v6M20 4L11 13M9 5H6a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-3" /></svg>
            Exporter
          </button>
        </nav>

      ${cardsHtml}
      </div>
    </div>
  `;

  container.querySelector('[data-go-home]')?.addEventListener('click', () => actions.goHome());
  container.querySelector('#btn-open-ai-settings')?.addEventListener('click', openAiSettingsModal);
  container.querySelector('#btn-home-profile')?.addEventListener('click', () =>
    showToast('Profil local : AbsoluteComics fonctionne sans compte, tout reste sur cette machine.')
  );
  container.querySelector('#btn-hero-new-project')?.addEventListener('click', () =>
    openNewProjectModal(actions.onProjectCreated)
  );
  container.querySelector('#btn-empty-create')?.addEventListener('click', () =>
    openNewProjectModal(actions.onProjectCreated)
  );
  container.querySelector('#btn-home-continue')?.addEventListener('click', () => {
    if (latestProject) actions.openProject(latestProject.id, 'board');
  });
  container.querySelector('#btn-home-export')?.addEventListener('click', () => {
    if (state.projects.length === 1) {
      actions.openExportProject(state.projects[0].id);
      return;
    }
    openModal({
      title: 'Exporter',
      bodyHtml: `
        <p style="margin:0 0 12px;color:var(--ink-secondary);">Choisissez le projet à exporter (aperçu, PNG, PDF ou bandeau Webtoon).</p>
        <div style="display:flex;flex-direction:column;gap:8px;">
          ${state.projects
            .map(
              (p) => `
                <button type="button" class="btn" data-export-pick="${escapeHtml(p.id)}" style="justify-content:space-between;">
                  <span>${escapeHtml(p.title)}</span>
                  <span class="meta-line tabular">${p.updatedAt ? new Intl.DateTimeFormat('fr-FR', { day: '2-digit', month: 'short', year: 'numeric' }).format(new Date(p.updatedAt)) : ''}</span>
                </button>`
            )
            .join('')}
        </div>
      `,
      onMount(dialog, close) {
        dialog.querySelectorAll('[data-export-pick]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const id = btn.dataset.exportPick;
            close();
            actions.openExportProject(id);
          });
        });
      },
    });
  });

  container.querySelectorAll('.project-card').forEach((card) => {
    const open = () => actions.openProject(card.dataset.projectId, 'board');
    card.addEventListener('click', (e) => {
      if (e.target.closest('[data-delete-project]')) return;
      open();
    });
    card.addEventListener('keydown', (e) => {
      if (e.target.closest('[data-delete-project]')) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        open();
      }
    });
  });

  container.querySelectorAll('[data-delete-project]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetId = btn.dataset.deleteProject;
      const prj = state.projects.find((p) => p.id === targetId);
      if (!prj) return;
      openModal({
        title: 'Supprimer le projet',
        bodyHtml: `
          <p>Confirmez-vous la suppression définitive de <strong>${escapeHtml(prj.title)}</strong> ainsi que ses planches et images associées dans <code>./images/${escapeHtml(prj.slug)}/</code> ?</p>
          <div class="modal-footer">
            <button type="button" class="btn" data-modal-cancel>Annuler</button>
            <button type="button" class="btn btn-danger" id="btn-confirm-delete-project">Supprimer définitivement</button>
          </div>
        `,
        onMount(dialog, close) {
          dialog.querySelector('[data-modal-cancel]')?.addEventListener('click', close);
          dialog.querySelector('#btn-confirm-delete-project')?.addEventListener('click', async () => {
            try {
              await apiRequest('DELETE', `/api/projects/${encodeURIComponent(targetId)}`);
              close();
              showToast(`Projet « ${prj.title} » supprimé.`, 'success');
              await actions.reloadProjects(targetId);
            } catch (err) {
              showToast(err.message, 'error');
            }
          });
        },
      });
    });
  });
}
