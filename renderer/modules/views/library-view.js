import { MAX_PANEL_LAYERS } from '/shared/panel-layers.mjs';
import { apiRequest, readFileAsBase64, resolveMediaUrl } from '../api.js';
import { escapeHtml, showToast } from '../ui-helpers.js';
import { openAiSettingsModal } from '../modals/ai-settings-modal.js';

export function renderLibraryView(container, state, actions) {
  const ws = state.workspace;
  if (!ws) {
    container.innerHTML = `<div class="empty-state-box"><p>Sélectionnez d’abord un projet.</p></div>`;
    return;
  }

  const filter = state.libraryFilter || 'all';
  const assets =
    filter === 'all'
      ? ws.mediaAssets
      : ws.mediaAssets.filter((a) => a.category === filter);

  const activePage = ws.pages.find((p) => p.id === state.activePageId) || ws.pages[0];
  const activePanel = ws.panels.find((p) => p.id === state.selectedPanelId);

  container.innerHTML = `
    <div class="studio-subbar">
      <div class="studio-subbar-group">
        <span class="studio-project-title">${escapeHtml(ws.project.title)}</span>
        <span class="meta-sep" aria-hidden="true">·</span>
        <span class="meta-line">Dossier <span class="tabular">./images/${escapeHtml(ws.project.slug)}/</span></span>
      </div>
      <div class="studio-subbar-group">
        <button type="button" class="btn btn-sm" id="btn-lib-ai-settings">Paramètres IA</button>
        <label class="btn btn-primary btn-sm" for="lib-upload-input" style="margin:0;">Importer une image</label>
        <input id="lib-upload-input" type="file" accept="image/png,image/jpeg,image/webp" hidden />
      </div>
    </div>

    <div class="library-page">
      <div class="projects-controls">
        <div class="segmented" role="tablist" aria-label="Filtrer les médias">
          <button type="button" class="${filter === 'all' ? 'is-active' : ''}" data-lib-filter="all">Tout (${ws.mediaAssets.length})</button>
          <button type="button" class="${filter === 'character' ? 'is-active' : ''}" data-lib-filter="character">Personnages</button>
          <button type="button" class="${filter === 'background' ? 'is-active' : ''}" data-lib-filter="background">Décors</button>
          <button type="button" class="${filter === 'prop' ? 'is-active' : ''}" data-lib-filter="prop">Props</button>
          <button type="button" class="${filter === 'style' ? 'is-active' : ''}" data-lib-filter="style">Styles</button>
          <button type="button" class="${filter === 'panel' ? 'is-active' : ''}" data-lib-filter="panel">Cases</button>
          <button type="button" class="${filter === 'cover' ? 'is-active' : ''}" data-lib-filter="cover">Couvertures</button>
        </div>

        <div style="display:flex;align-items:center;gap:8px;">
          <label for="lib-upload-category" style="font-size:12px;color:var(--ink-secondary);">Catégorie d'import :</label>
          <select id="lib-upload-category" class="select" style="width:auto;min-width:140px;">
            <option value="panel">Case</option>
            <option value="character">Personnage</option>
            <option value="background">Décor</option>
            <option value="prop">Prop</option>
            <option value="style">Style</option>
            <option value="cover">Couverture</option>
          </select>
        </div>
      </div>

      ${
        assets.length === 0
          ? `<div class="empty-state-box">
              <p>Aucune image dans cette catégorie. Importez un visuel ou générez une case via ComfyUI.</p>
            </div>`
          : `<div class="media-grid">
              ${assets
                .map((asset) => {
                  const isCover = ws.project.coverMediaId === asset.id;
                  return `
                    <article class="media-card">
                      <div class="media-thumb">
                        <img src="${escapeHtml(resolveMediaUrl(asset.relativePath))}" alt="${escapeHtml(asset.title)}" />
                      </div>
                      <div class="media-meta">
                        <strong style="font-size:13px;">${escapeHtml(asset.title)}</strong>
                        <div class="media-path">${escapeHtml(asset.relativePath)}</div>
                        <div class="meta-line">
                          <span>${escapeHtml(asset.category)}</span>
                          ${
                            asset.width && asset.height
                              ? `<span class="meta-sep">·</span><span class="tabular">${asset.width}×${asset.height}</span>`
                              : ''
                          }
                        </div>
                        <div style="display:flex;gap:6px;flex-wrap:wrap;padding-top:6px;">
                          ${
                            activePanel
                              ? activePanel.mediaId || (activePanel.imageLayers || []).length > 0
                                ? `<button type="button" class="btn btn-primary btn-sm" data-stack-panel="${escapeHtml(asset.id)}">Superposer (case ${activePanel.sortOrder})</button>
                                   <button type="button" class="btn btn-sm" data-assign-panel="${escapeHtml(asset.id)}">Remplacer fond</button>`
                                : `<button type="button" class="btn btn-primary btn-sm" data-assign-panel="${escapeHtml(asset.id)}">Poser sur case ${activePanel.sortOrder}</button>
                                   <button type="button" class="btn btn-sm" data-stack-panel="${escapeHtml(asset.id)}">En couche</button>`
                              : ''
                          }
                          <button type="button" class="btn btn-sm" data-set-cover="${escapeHtml(asset.id)}" ${isCover ? 'disabled' : ''}>
                            ${isCover ? 'Couverture' : 'Définir couverture'}
                          </button>
                          <button type="button" class="btn btn-ghost btn-sm" data-delete-media="${escapeHtml(asset.id)}" aria-label="Supprimer ${escapeHtml(asset.title)}">Supprimer</button>
                        </div>
                      </div>
                    </article>
                  `;
                })
                .join('')}
            </div>`
      }
    </div>
  `;

  container.querySelector('#btn-lib-ai-settings')?.addEventListener('click', openAiSettingsModal);

  container.querySelectorAll('[data-lib-filter]').forEach((btn) => {
    btn.addEventListener('click', () => actions.setLibraryFilter(btn.dataset.libFilter));
  });

  container.querySelector('#lib-upload-input')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const category = container.querySelector('#lib-upload-category')?.value || 'panel';
    try {
      const dataBase64 = await readFileAsBase64(file);
      await apiRequest('POST', `/api/projects/${encodeURIComponent(ws.project.id)}/media`, {
        pageNumber: activePage?.pageNumber || 0,
        category,
        title: file.name.replace(/\.[^.]+$/, ''),
        fileName: file.name,
        mimeType: file.type,
        dataBase64,
      });
      showToast(`Image enregistrée dans ./images/${ws.project.slug}/`, 'success');
      await actions.refreshWorkspace();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  container.querySelectorAll('[data-assign-panel]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!activePanel) return;
      try {
        await apiRequest('PATCH', `/api/panels/${encodeURIComponent(activePanel.id)}`, {
          mediaId: btn.dataset.assignPanel,
        });
        showToast('Image assignée à la case active.', 'success');
        await actions.refreshWorkspace();
        actions.setView('board');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });

  container.querySelectorAll('[data-stack-panel]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!activePanel) return;
      const layers = (activePanel.imageLayers || []).map((l) => ({ ...l }));
      if (layers.length >= MAX_PANEL_LAYERS) {
        showToast(`Limite de ${MAX_PANEL_LAYERS} couches atteinte pour cette case.`, 'error');
        return;
      }
      const newLayer = {
        id: `lyr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}_${layers.length}`,
        mediaId: btn.dataset.stackPanel,
        fit: 'contain',
        zoom: 1,
        offsetX: 0,
        offsetY: 0,
      };
      try {
        await apiRequest('PATCH', `/api/panels/${encodeURIComponent(activePanel.id)}`, {
          imageLayers: [...layers, newLayer],
        });
        actions.selectLayer(newLayer.id, false);
        showToast(`Couche superposée sur la case ${activePanel.sortOrder}.`, 'success');
        await actions.refreshWorkspace();
        actions.setView('board');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });

  container.querySelectorAll('[data-set-cover]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await apiRequest('PATCH', `/api/projects/${encodeURIComponent(ws.project.id)}`, {
          coverMediaId: btn.dataset.setCover,
        });
        showToast('Couverture du projet mise à jour.', 'success');
        await actions.refreshWorkspace();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });

  container.querySelectorAll('[data-delete-media]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await apiRequest('DELETE', `/api/media/${encodeURIComponent(btn.dataset.deleteMedia)}`);
        showToast('Image supprimée du disque et de la base.', 'success');
        await actions.refreshWorkspace();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });
}
