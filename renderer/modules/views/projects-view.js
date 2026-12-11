import { FORMAT_PRESETS, getFormatPreset } from '/shared/formats.mjs';
import { apiRequest, resolveMediaUrl } from '../api.js';
import { escapeHtml, openModal, showToast } from '../ui-helpers.js';
import { openAiSettingsModal } from '../modals/ai-settings-modal.js';

export function openNewProjectModal(onCreated) {
  const formatOptions = Object.values(FORMAT_PRESETS)
    .map(
      (f) =>
        `<option value="${escapeHtml(f.id)}">${escapeHtml(f.label)} — ${escapeHtml(f.description)}</option>`
    )
    .join('');

  openModal({
    title: 'Créer un nouveau projet',
    bodyHtml: `
      <form id="new-project-form" style="display:flex;flex-direction:column;gap:14px;">
        <div class="field">
          <label for="new-project-title">Titre de l'œuvre</label>
          <input id="new-project-title" class="input" type="text" required placeholder="Ex. Les Chroniques de Brume" />
        </div>

        <div class="field">
          <label for="new-project-format">Format et gabarit éditorial</label>
          <select id="new-project-format" class="select">${formatOptions}</select>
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
          <button type="submit" class="btn btn-primary">Créer le projet</button>
        </div>
      </form>
    `,
    onMount(dialog, close) {
      dialog.querySelector('[data-modal-cancel]')?.addEventListener('click', close);
      const formatSelect = dialog.querySelector('#new-project-format');
      const tplSelect = dialog.querySelector('#new-project-template');

      formatSelect.addEventListener('change', () => {
        if (formatSelect.value === 'webtoon') tplSelect.value = 'webtoon_scroll';
        else if (formatSelect.value === 'manga') tplSelect.value = 'manga_dynamic';
        else tplSelect.value = 'grid_2x2';
      });

      dialog.querySelector('#new-project-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const title = dialog.querySelector('#new-project-title').value.trim();
        if (!title) return;
        try {
          const workspace = await apiRequest('POST', '/api/projects', {
            title,
            format: formatSelect.value,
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

              return `
                <article class="project-card" data-project-id="${escapeHtml(prj.id)}">
                  <div class="project-cover">
                    ${
                      coverUrl
                        ? `<img src="${escapeHtml(coverUrl)}" alt="Couverture de ${escapeHtml(prj.title)}" />`
                        : `<div class="cover-fallback">
                            <strong style="font-family:var(--font-display);font-size:18px;color:var(--ink-primary);">${escapeHtml(prj.title)}</strong>
                            <span>${escapeHtml(preset.shortLabel)}</span>
                           </div>`
                    }
                  </div>
                  <div class="project-body">
                    <div class="meta-line">
                      <span>${escapeHtml(preset.shortLabel)}</span>
                      <span class="meta-sep" aria-hidden="true">·</span>
                      <span>${escapeHtml(dirLabel)}</span>
                      <span class="meta-sep" aria-hidden="true">·</span>
                      <span class="tabular">${prj.pageCount} planche${prj.pageCount > 1 ? 's' : ''}</span>
                    </div>
                    <h2 class="project-title">${escapeHtml(prj.title)}</h2>
                    <p class="project-synopsis">${escapeHtml(prj.synopsis || 'Aucune note de synopsis renseignée.')}</p>
                    <div class="project-actions">
                      <button type="button" class="btn btn-primary btn-sm" data-open-project="${escapeHtml(prj.id)}">Ouvrir dans l'atelier</button>
                      <button type="button" class="btn btn-ghost btn-sm" data-delete-project="${escapeHtml(prj.id)}" aria-label="Supprimer le projet ${escapeHtml(prj.title)}">Supprimer</button>
                    </div>
                  </div>
                </article>
              `;
            })
            .join('')}
        </div>`;

  container.innerHTML = `
    <div class="projects-page">
      <section class="projects-hero">
        <div>
          <h1>Atelier de création séquentielle</h1>
          <p>Rédigez vos scénarios, composez vos planches en BD, comics, manga ou webtoon, générez vos cases avec vos serveurs IA locaux et exportez en haute résolution.</p>
        </div>
        <div style="display:flex;gap:10px;flex-wrap:wrap;">
          <button type="button" class="btn" id="btn-open-ai-settings">Paramètres IA</button>
          <button type="button" class="btn btn-ink" id="btn-hero-new-project">Nouveau projet</button>
        </div>
      </section>

      <div class="projects-controls">
        <div class="segmented" role="tablist" aria-label="Filtrer par format">
          <button type="button" class="${filter === 'all' ? 'is-active' : ''}" data-filter="all">Tous</button>
          <button type="button" class="${filter === 'bd' ? 'is-active' : ''}" data-filter="bd">BD franco-belge</button>
          <button type="button" class="${filter === 'comics' ? 'is-active' : ''}" data-filter="comics">Comics</button>
          <button type="button" class="${filter === 'manga' ? 'is-active' : ''}" data-filter="manga">Manga</button>
          <button type="button" class="${filter === 'webtoon' ? 'is-active' : ''}" data-filter="webtoon">Webtoon</button>
        </div>
        <div class="meta-line">
          <span class="tabular">${filtered.length} projet${filtered.length > 1 ? 's' : ''}</span>
          <span class="meta-sep" aria-hidden="true">·</span>
          <span>Stockage SQLite et ./images/</span>
        </div>
      </div>

      ${cardsHtml}
    </div>
  `;

  container.querySelector('#btn-open-ai-settings')?.addEventListener('click', openAiSettingsModal);
  container.querySelector('#btn-hero-new-project')?.addEventListener('click', () =>
    openNewProjectModal(actions.onProjectCreated)
  );
  container.querySelector('#btn-empty-create')?.addEventListener('click', () =>
    openNewProjectModal(actions.onProjectCreated)
  );

  container.querySelectorAll('[data-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      actions.setProjectFilter(btn.dataset.filter);
    });
  });

  container.querySelectorAll('[data-open-project]').forEach((btn) => {
    btn.addEventListener('click', () => {
      actions.openProject(btn.dataset.openProject, 'board');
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
