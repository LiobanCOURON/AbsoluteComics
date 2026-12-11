import { buildPdfFromJpegPages } from '/shared/pdf-builder.mjs';
import { getFormatPreset } from '/shared/formats.mjs';
import { renderPageToCanvas, renderWebtoonStripToCanvas } from '../compositor.js';
import { escapeHtml, showToast } from '../ui-helpers.js';

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function dataUrlToBytes(dataUrl) {
  const base64 = dataUrl.split(',')[1];
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

export async function renderExportView(container, state, actions) {
  const ws = state.workspace;
  if (!ws) {
    container.innerHTML = `<div class="empty-state-box"><p>Sélectionnez d’abord un projet.</p></div>`;
    return;
  }

  const preset = getFormatPreset(ws.project.format);
  const activePage = ws.pages.find((p) => p.id === state.activePageId) || ws.pages[0];

  container.innerHTML = `
    <div class="studio-subbar">
      <div class="studio-subbar-group">
        <button type="button" class="btn btn-sm" id="btn-export-home">Accueil</button>
        <button type="button" class="btn btn-sm" id="btn-export-board">← Atelier</button>
        <span class="studio-project-title">${escapeHtml(ws.project.title)}</span>
        <span class="meta-sep" aria-hidden="true">·</span>
        <span class="meta-line">${escapeHtml(preset.shortLabel)} · Aperçu final et exportation</span>
      </div>
    </div>

    <div class="export-workspace">
      <aside class="export-panel">
        <h2 style="margin:0;font-family:var(--font-display);font-size:20px;">Exporter l'œuvre</h2>
        <p style="margin:0;font-size:13px;color:var(--ink-secondary);">
          Le rendu final assemble les illustrations, bordures, trames éventuelles, bulles et lettrage sans aucun repère d'édition.
        </p>

        <div class="field">
          <label for="exp-page-select">Planche à prévisualiser</label>
          <select id="exp-page-select" class="select">
            ${ws.pages
              .map(
                (pg) =>
                  `<option value="${escapeHtml(pg.id)}" ${pg.id === activePage?.id ? 'selected' : ''}>P${String(pg.pageNumber).padStart(2, '0')} — ${escapeHtml(pg.title)}</option>`
              )
              .join('')}
          </select>
        </div>

        <div class="field">
          <label for="exp-scale">Résolution d'export</label>
          <select id="exp-scale" class="select tabular">
            <option value="1">Standard (1× — ${activePage?.pageWidth || 1654}×${activePage?.pageHeight || 2339} px)</option>
            <option value="1.5">Impression 300 DPI (1.5×)</option>
            <option value="0.75">Web optimisé (0.75×)</option>
          </select>
        </div>

        <div style="display:flex;flex-direction:column;gap:10px;padding-top:6px;">
          <button type="button" class="btn btn-primary" id="btn-export-png">Exporter la planche en PNG</button>
          <button type="button" class="btn btn-ink" id="btn-export-pdf">Exporter toutes les planches en PDF</button>
          <button type="button" class="btn" id="btn-export-webtoon">Exporter en bandeau vertical Webtoon (PNG)</button>
        </div>

        <div id="export-status" class="status-banner" hidden></div>
      </aside>

      <section class="export-preview-stage" id="export-preview-stage" aria-label="Aperçu de la planche exportée">
        <div class="loading-state">Génération de l'aperçu haute définition…</div>
      </section>
    </div>
  `;

  const stage = container.querySelector('#export-preview-stage');
  const statusEl = container.querySelector('#export-status');

  container.querySelector('#btn-export-home')?.addEventListener('click', () => actions?.goHome());
  container.querySelector('#btn-export-board')?.addEventListener('click', () => actions?.setView('board'));

  const drawPreview = async (pageId) => {
    const page = ws.pages.find((p) => p.id === pageId) || activePage;
    if (!page) return;
    const panels = ws.panels.filter((p) => p.pageId === page.id).sort((a, b) => a.sortOrder - b.sortOrder);
    const bubbles = ws.bubbles.filter((b) => b.pageId === page.id);
    const canvas = await renderPageToCanvas(page, panels, bubbles, ws.project, { scale: 0.45 });
    stage.innerHTML = '';
    stage.appendChild(canvas);
  };

  await drawPreview(activePage?.id);

  container.querySelector('#exp-page-select')?.addEventListener('change', (e) => {
    drawPreview(e.target.value);
  });

  container.querySelector('#btn-export-png')?.addEventListener('click', async () => {
    const pageId = container.querySelector('#exp-page-select').value;
    const scale = Number(container.querySelector('#exp-scale').value) || 1;
    const page = ws.pages.find((p) => p.id === pageId) || activePage;
    if (!page) return;
    statusEl.hidden = false;
    statusEl.className = 'status-banner';
    statusEl.textContent = 'Rendu PNG haute résolution en cours…';
    try {
      const panels = ws.panels.filter((p) => p.pageId === page.id).sort((a, b) => a.sortOrder - b.sortOrder);
      const bubbles = ws.bubbles.filter((b) => b.pageId === page.id);
      const canvas = await renderPageToCanvas(page, panels, bubbles, ws.project, { scale });
      canvas.toBlob((blob) => {
        if (!blob) return;
        const filename = `${ws.project.slug}-p${String(page.pageNumber).padStart(2, '0')}.png`;
        triggerDownload(blob, filename);
        statusEl.className = 'status-banner is-ok';
        statusEl.textContent = `Planche exportée : ${filename}`;
        showToast(`PNG exporté (${filename})`, 'success');
      }, 'image/png');
    } catch (err) {
      statusEl.className = 'status-banner is-error';
      statusEl.textContent = err.message;
    }
  });

  container.querySelector('#btn-export-pdf')?.addEventListener('click', async () => {
    const scale = Math.min(1, Number(container.querySelector('#exp-scale').value) || 1);
    statusEl.hidden = false;
    statusEl.className = 'status-banner';
    statusEl.textContent = `Assemblage du PDF (${ws.pages.length} planche${ws.pages.length > 1 ? 's' : ''})…`;
    try {
      const jpegPages = [];
      for (const page of ws.pages) {
        const panels = ws.panels.filter((p) => p.pageId === page.id).sort((a, b) => a.sortOrder - b.sortOrder);
        const bubbles = ws.bubbles.filter((b) => b.pageId === page.id);
        const canvas = await renderPageToCanvas(page, panels, bubbles, ws.project, { scale });
        const jpegDataUrl = canvas.toDataURL('image/jpeg', 0.92);
        jpegPages.push({
          width: canvas.width,
          height: canvas.height,
          jpegBytes: dataUrlToBytes(jpegDataUrl),
        });
      }
      const pdfBytes = buildPdfFromJpegPages(jpegPages);
      const blob = new Blob([pdfBytes], { type: 'application/pdf' });
      const filename = `${ws.project.slug}.pdf`;
      triggerDownload(blob, filename);
      statusEl.className = 'status-banner is-ok';
      statusEl.textContent = `Document PDF multipages exporté : ${filename}`;
      showToast(`PDF exporté (${filename})`, 'success');
    } catch (err) {
      statusEl.className = 'status-banner is-error';
      statusEl.textContent = err.message;
    }
  });

  container.querySelector('#btn-export-webtoon')?.addEventListener('click', async () => {
    statusEl.hidden = false;
    statusEl.className = 'status-banner';
    statusEl.textContent = 'Assemblage du bandeau vertical Webtoon…';
    try {
      const strip = await renderWebtoonStripToCanvas(
        ws.pages,
        ws.panels,
        ws.bubbles,
        ws.project,
        { scale: 0.75 }
      );
      strip.toBlob((blob) => {
        if (!blob) return;
        const filename = `${ws.project.slug}-webtoon.png`;
        triggerDownload(blob, filename);
        statusEl.className = 'status-banner is-ok';
        statusEl.textContent = `Bandeau Webtoon exporté : ${filename}`;
        showToast(`Bandeau Webtoon exporté (${filename})`, 'success');
      }, 'image/png');
    } catch (err) {
      statusEl.className = 'status-banner is-error';
      statusEl.textContent = err.message;
    }
  });
}
