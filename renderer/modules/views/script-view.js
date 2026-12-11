import { getFormatPreset } from '/shared/formats.mjs';
import { apiRequest } from '../api.js';
import { escapeHtml, showToast } from '../ui-helpers.js';
import { openAiSettingsModal } from '../modals/ai-settings-modal.js';

export function renderScriptView(container, state, actions) {
  const ws = state.workspace;
  if (!ws) {
    container.innerHTML = `<div class="empty-state-box"><p>Sélectionnez d’abord un projet.</p></div>`;
    return;
  }

  const preset = getFormatPreset(ws.project.format);
  const activePage = ws.pages.find((p) => p.id === state.activePageId) || ws.pages[0];
  const pagePanels = activePage
    ? ws.panels.filter((p) => p.pageId === activePage.id).sort((a, b) => a.sortOrder - b.sortOrder)
    : [];
  const pageBubbles = activePage ? ws.bubbles.filter((b) => b.pageId === activePage.id) : [];

  const chaptersHtml = ws.chapters
    .map((ch) => {
      const chPages = ws.pages.filter((pg) => pg.chapterId === ch.id);
      return `
        <div class="chapter-group">
          <div class="chapter-label">${escapeHtml(ch.title)}</div>
          ${chPages
            .map(
              (pg) => `
              <button type="button" class="page-list-item ${activePage?.id === pg.id ? 'is-active' : ''}" data-select-page="${escapeHtml(pg.id)}">
                <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(pg.title)}</span>
                <span class="tabular" style="font-size:11px;">P${String(pg.pageNumber).padStart(2, '0')}</span>
              </button>
            `
            )
            .join('')}
        </div>
      `;
    })
    .join('');

  const panelsHtml = pagePanels
    .map((panel) => {
      const linkedBubbles = pageBubbles.filter((b) => b.panelId === panel.id);
      return `
        <article class="script-panel-card" data-script-panel="${escapeHtml(panel.id)}">
          <div class="script-panel-header">
            <div style="display:flex;align-items:center;gap:10px;">
              <strong style="font-family:var(--font-display);font-size:16px;">Case <span class="tabular">${panel.sortOrder}</span></strong>
              <span class="meta-line tabular">${Math.round(panel.w)}% × ${Math.round(panel.h)}%</span>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              <button type="button" class="btn btn-sm" data-llm-prompt="${escapeHtml(panel.id)}">Prompt via LLM</button>
              <button type="button" class="btn btn-sm" data-goto-panel="${escapeHtml(panel.id)}">Voir sur la planche</button>
            </div>
          </div>

          <div class="grid-2">
            <div class="field">
              <label for="sc-text-${escapeHtml(panel.id)}">Scénario & mise en scène</label>
              <textarea id="sc-text-${escapeHtml(panel.id)}" class="textarea" rows="3" data-panel-field="scriptText" data-panel-id="${escapeHtml(panel.id)}" placeholder="Décrivez l'action, le cadrage et l'ambiance…">${escapeHtml(panel.scriptText)}</textarea>
            </div>
            <div class="field">
              <label for="sc-prompt-${escapeHtml(panel.id)}">Prompt d'illustration (ComfyUI)</label>
              <textarea id="sc-prompt-${escapeHtml(panel.id)}" class="textarea" rows="3" data-panel-field="imagePrompt" data-panel-id="${escapeHtml(panel.id)}" placeholder="Prompt visuel en anglais pour ComfyUI…">${escapeHtml(panel.imagePrompt)}</textarea>
            </div>
          </div>

          <div style="display:flex;flex-direction:column;gap:8px;">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
              <span style="font-size:12px;font-weight:700;color:var(--ink-secondary);">Dialogues & cartouches liés à la case (${linkedBubbles.length})</span>
              <button type="button" class="btn btn-sm" data-add-panel-bubble="${escapeHtml(panel.id)}">+ Ajouter un dialogue</button>
            </div>
            ${
              linkedBubbles.length === 0
                ? `<p style="margin:0;font-size:12px;color:var(--ink-muted);">Aucun dialogue posé sur cette case.</p>`
                : linkedBubbles
                    .map(
                      (b) => `
                    <div class="dialogue-row" data-bubble-row="${escapeHtml(b.id)}">
                      <select class="select" aria-label="Type de bulle" data-bubble-field="type" data-bubble-id="${escapeHtml(b.id)}">
                        <option value="speech" ${b.type === 'speech' ? 'selected' : ''}>Bulle</option>
                        <option value="thought" ${b.type === 'thought' ? 'selected' : ''}>Pensée</option>
                        <option value="shout" ${b.type === 'shout' ? 'selected' : ''}>Cri</option>
                        <option value="caption" ${b.type === 'caption' ? 'selected' : ''}>Cartouche</option>
                      </select>
                      <input class="input" type="text" placeholder="Locuteur" aria-label="Locuteur" value="${escapeHtml(b.speaker)}" data-bubble-field="speaker" data-bubble-id="${escapeHtml(b.id)}" />
                      <input class="input" type="text" placeholder="Texte du dialogue…" aria-label="Texte du dialogue" value="${escapeHtml(b.text)}" data-bubble-field="text" data-bubble-id="${escapeHtml(b.id)}" />
                      <div style="display:flex;gap:4px;">
                        <button type="button" class="btn btn-sm" data-llm-rewrite="${escapeHtml(b.id)}" title="Reformuler avec le LLM local">IA</button>
                        <button type="button" class="btn btn-ghost btn-sm" data-del-bubble="${escapeHtml(b.id)}" aria-label="Supprimer le dialogue">✕</button>
                      </div>
                    </div>
                  `
                    )
                    .join('')
            }
          </div>
        </article>
      `;
    })
    .join('');

  container.innerHTML = `
    <div class="studio-subbar">
      <div class="studio-subbar-group">
        <span class="studio-project-title">${escapeHtml(ws.project.title)}</span>
        <span class="meta-sep" aria-hidden="true">·</span>
        <span class="meta-line">${escapeHtml(preset.shortLabel)} · Atelier Scénario</span>
      </div>
      <div class="studio-subbar-group">
        <button type="button" class="btn btn-sm" id="btn-script-ai-settings">Paramètres IA</button>
        <button type="button" class="btn btn-primary btn-sm" id="btn-script-open-board">Éditer la planche</button>
      </div>
    </div>

    <div class="script-workspace">
      <aside class="rail-left" aria-label="Chapitres et planches">
        <div class="rail-section">
          <div class="rail-heading">
            <span>Chapitres et planches</span>
            <button type="button" class="btn btn-sm" id="btn-script-add-page">+ Planche</button>
          </div>
          ${chaptersHtml}
        </div>
      </aside>

      <section class="script-editor-pane">
        <div class="llm-assistant-box">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">
            <div>
              <strong style="font-family:var(--font-display);font-size:16px;">Assistant de découpage LLM</strong>
              <div class="meta-line">Génère les descriptions de cases, prompts d'image et dialogues sur la planche active via votre serveur local (Ollama / LM Studio / llama.cpp).</div>
            </div>
          </div>
          <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;">
            <input id="llm-breakdown-input" class="input" type="text" style="flex:1;min-width:240px;" placeholder="Ex. Solène découvre un passage secret sous le phare pendant que la marée monte…" />
            <button type="button" class="btn btn-ink" id="btn-llm-breakdown">Découper la planche via LLM</button>
          </div>
          <div id="llm-script-status" class="status-banner" hidden></div>
        </div>

        ${
          activePage
            ? `
              <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">
                <h2 style="margin:0;font-family:var(--font-display);font-size:22px;">${escapeHtml(activePage.title)}</h2>
                <span class="meta-line tabular">${pagePanels.length} case${pagePanels.length > 1 ? 's' : ''} · ${pageBubbles.length} bulle${pageBubbles.length > 1 ? 's' : ''}</span>
              </div>
              ${panelsHtml || '<div class="empty-state-box"><p>Cette planche ne contient aucune case. Ajoutez-en depuis l’onglet Planche.</p></div>'}
            `
            : '<div class="empty-state-box"><p>Aucune planche disponible.</p></div>'
        }
      </section>
    </div>
  `;

  container.querySelector('#btn-script-ai-settings')?.addEventListener('click', openAiSettingsModal);
  container.querySelector('#btn-script-open-board')?.addEventListener('click', () => {
    actions.setView('board');
  });

  container.querySelectorAll('[data-select-page]').forEach((btn) => {
    btn.addEventListener('click', () => actions.selectPage(btn.dataset.selectPage));
  });

  container.querySelector('#btn-script-add-page')?.addEventListener('click', async () => {
    const ch = ws.chapters[0];
    if (!ch) return;
    try {
      const res = await apiRequest('POST', `/api/chapters/${encodeURIComponent(ch.id)}/pages`, {});
      await actions.refreshWorkspace(res.page.id);
      showToast('Nouvelle planche ajoutée au chapitre.', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Panel text autosave on change/blur
  container.querySelectorAll('[data-panel-field]').forEach((el) => {
    el.addEventListener('change', async () => {
      try {
        await apiRequest('PATCH', `/api/panels/${encodeURIComponent(el.dataset.panelId)}`, {
          [el.dataset.panelField]: el.value,
        });
        await actions.refreshWorkspace(activePage?.id, false);
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });

  // Dialogue autosave
  container.querySelectorAll('[data-bubble-field]').forEach((el) => {
    el.addEventListener('change', async () => {
      try {
        await apiRequest('PATCH', `/api/bubbles/${encodeURIComponent(el.dataset.bubbleId)}`, {
          [el.dataset.bubbleField]: el.value,
        });
        await actions.refreshWorkspace(activePage?.id, false);
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });

  container.querySelectorAll('[data-add-panel-bubble]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const panel = pagePanels.find((p) => p.id === btn.dataset.addPanelBubble);
      if (!panel || !activePage) return;
      try {
        await apiRequest('POST', `/api/pages/${encodeURIComponent(activePage.id)}/bubbles`, {
          panelId: panel.id,
          type: 'speech',
          speaker: 'Personnage',
          text: 'Nouvelle réplique…',
          x: Math.min(72, panel.x + 4),
          y: Math.min(82, panel.y + 4),
          w: Math.min(34, Math.max(22, panel.w * 0.62)),
          h: 11,
          tailX: panel.x + panel.w * 0.45,
          tailY: Math.min(95, panel.y + panel.h * 0.48),
        });
        await actions.refreshWorkspace(activePage.id);
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });

  container.querySelectorAll('[data-del-bubble]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await apiRequest('DELETE', `/api/bubbles/${encodeURIComponent(btn.dataset.delBubble)}`);
        await actions.refreshWorkspace(activePage?.id);
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });

  container.querySelectorAll('[data-goto-panel]').forEach((btn) => {
    btn.addEventListener('click', () => {
      actions.selectPanel(btn.dataset.gotoPanel);
      actions.setView('board');
    });
  });

  // LLM: breakdown page
  container.querySelector('#btn-llm-breakdown')?.addEventListener('click', async () => {
    const idea = container.querySelector('#llm-breakdown-input')?.value.trim();
    const status = container.querySelector('#llm-script-status');
    if (!idea) {
      showToast('Décrivez d’abord l’idée de la scène à découper.', 'error');
      return;
    }
    status.hidden = false;
    status.className = 'status-banner';
    status.textContent = 'Interrogation du serveur LLM local en cours…';
    try {
      const res = await apiRequest('POST', '/api/ai/llm/generate', {
        mode: 'scene_breakdown',
        format: ws.project.format,
        synopsis: ws.project.synopsis,
        panelCount: Math.max(2, pagePanels.length || 4),
        instruction: idea,
      });

      if (Array.isArray(res.panels) && res.panels.length > 0) {
        const dialogueHints = [];
        for (let i = 0; i < Math.min(res.panels.length, pagePanels.length); i += 1) {
          const gen = res.panels[i];
          const targetPanel = pagePanels[i];
          await apiRequest('PATCH', `/api/panels/${encodeURIComponent(targetPanel.id)}`, {
            scriptText: gen.scriptText || '',
            imagePrompt: gen.imagePrompt || '',
          });
          const hint = gen.dialogueSuggestion || gen.dialogue;
          if (hint) {
            dialogueHints.push(`Case ${targetPanel.sortOrder} : « ${hint} »`);
          }
        }
        status.className = 'status-banner is-ok';
        status.textContent = dialogueHints.length
          ? `Prompts et découpage appliqués (sans placement automatique). Idées de dialogues : ${dialogueHints.join(' · ')}`
          : 'Prompts et descriptions appliqués aux cases.';
        await actions.refreshWorkspace(activePage?.id);
      } else {
        status.className = 'status-banner is-ok';
        status.textContent = res.text || 'Réponse reçue.';
      }
    } catch (err) {
      status.className = 'status-banner is-error';
      status.textContent = err.message;
    }
  });

  // LLM: generate image prompt for a panel
  container.querySelectorAll('[data-llm-prompt]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const panel = pagePanels.find((p) => p.id === btn.dataset.llmPrompt);
      if (!panel) return;
      const status = container.querySelector('#llm-script-status');
      status.hidden = false;
      status.className = 'status-banner';
      status.textContent = `Génération du prompt d'image pour la case ${panel.sortOrder}…`;
      try {
        const res = await apiRequest('POST', '/api/ai/llm/generate', {
          mode: 'image_prompt',
          format: ws.project.format,
          scriptText: panel.scriptText || 'Comic panel scene',
        });
        await apiRequest('PATCH', `/api/panels/${encodeURIComponent(panel.id)}`, {
          imagePrompt: res.text || '',
        });
        status.className = 'status-banner is-ok';
        status.textContent = `Prompt mis à jour pour la case ${panel.sortOrder}.`;
        await actions.refreshWorkspace(activePage?.id);
      } catch (err) {
        status.className = 'status-banner is-error';
        status.textContent = err.message;
      }
    });
  });

  // LLM: rewrite bubble dialogue
  container.querySelectorAll('[data-llm-rewrite]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const bubble = pageBubbles.find((b) => b.id === btn.dataset.llmRewrite);
      const panel = pagePanels.find((p) => p.id === bubble?.panelId);
      if (!bubble) return;
      const status = container.querySelector('#llm-script-status');
      status.hidden = false;
      status.className = 'status-banner';
      status.textContent = 'Reformulation du dialogue via LLM…';
      try {
        const res = await apiRequest('POST', '/api/ai/llm/generate', {
          mode: 'rewrite_dialogue',
          format: ws.project.format,
          scriptText: panel?.scriptText || '',
          dialogue: bubble.text,
        });
        if (res.text) {
          await apiRequest('PATCH', `/api/bubbles/${encodeURIComponent(bubble.id)}`, {
            text: res.text,
          });
          status.className = 'status-banner is-ok';
          status.textContent = 'Dialogue reformulé.';
          await actions.refreshWorkspace(activePage?.id);
        }
      } catch (err) {
        status.className = 'status-banner is-error';
        status.textContent = err.message;
      }
    });
  });
}
