import { apiRequest } from '../api.js';
import { escapeHtml, openModal, showToast } from '../ui-helpers.js';

export async function openAiSettingsModal() {
  let settings;
  let workflows = [];
  try {
    const [settingsRes, workflowsRes] = await Promise.all([
      apiRequest('GET', '/api/settings'),
      apiRequest('GET', '/api/workflows').catch(() => ({ workflows: [] })),
    ]);
    settings = settingsRes.settings;
    workflows = workflowsRes.workflows || [];
  } catch (err) {
    showToast(err.message, 'error');
    return;
  }

  const defaultWorkflowId = settings.comfyui?.defaultWorkflowId || '';
  const defaultI2iWorkflowId = settings.comfyui?.defaultI2iWorkflowId || '';
  const validWorkflows = workflows.filter((w) => !w.error);
  const workflowOptions = validWorkflows
    .map(
      (w) =>
        `<option value="${escapeHtml(w.id)}" ${w.id === defaultWorkflowId ? 'selected' : ''}>${escapeHtml(w.name)}${w.hasLoadImage ? ' · img2img' : ''}</option>`
    )
    .join('');
  const i2iWorkflowOptions = validWorkflows
    .filter((w) => w.hasLoadImage)
    .map(
      (w) =>
        `<option value="${escapeHtml(w.id)}" ${w.id === defaultI2iWorkflowId ? 'selected' : ''}>${escapeHtml(w.name)} (${w.loadImageCount} réf.)</option>`
    )
    .join('');

  openModal({
    title: 'Paramètres IA locaux (LLM et ComfyUI)',
    bodyHtml: `
      <form id="ai-settings-form" style="display:flex;flex-direction:column;gap:18px;">
        <section class="inspector-group">
          <h3 class="inspector-title">Serveur LLM compatible OpenAI</h3>
          <div class="grid-2">
            <div class="field">
              <label for="llm-endpoint">URL de base (Ollama, LM Studio, llama.cpp)</label>
              <input id="llm-endpoint" class="input" type="url" required value="${escapeHtml(settings.llm?.endpoint || 'http://localhost:11434/v1')}" />
            </div>
            <div class="field">
              <label for="llm-model">Nom du modèle</label>
              <input id="llm-model" class="input" type="text" required value="${escapeHtml(settings.llm?.model || 'llama3.1:8b')}" />
            </div>
          </div>
          <div class="grid-2">
            <div class="field">
              <label for="llm-apikey">Clé API (optionnelle en local)</label>
              <input id="llm-apikey" class="input" type="password" value="${escapeHtml(settings.llm?.apiKey || '')}" placeholder="Laisser vide pour Ollama / llama.cpp" />
            </div>
            <div class="field">
              <label for="llm-temp">Température</label>
              <input id="llm-temp" class="input tabular" type="number" step="0.1" min="0" max="2" value="${escapeHtml(settings.llm?.temperature ?? 0.7)}" />
            </div>
          </div>
          <div class="field">
            <label for="llm-vision">Vision (envoi d’images au LLM)</label>
            <select id="llm-vision" class="select">
              <option value="auto" ${(settings.llm?.vision || 'auto') === 'auto' ? 'selected' : ''}>Auto-détecter selon le nom du modèle (recommandé)</option>
              <option value="enabled" ${settings.llm?.vision === 'enabled' ? 'selected' : ''}>Toujours actif (modèle multimodal / vision)</option>
              <option value="disabled" ${settings.llm?.vision === 'disabled' ? 'selected' : ''}>Désactivé (texte seul)</option>
            </select>
            <div class="meta-line">
              Si compatible, le chatbot reçoit les images de référence et peut inspecter visuellement les planches via l’outil <code>view_page</code>.
            </div>
          </div>
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
            <button type="button" id="btn-test-llm" class="btn btn-sm">Tester la connexion LLM</button>
            <div id="llm-models-list" class="meta-line"></div>
          </div>
          <div id="llm-test-status" class="status-banner" hidden></div>
        </section>

        <section class="inspector-group">
          <h3 class="inspector-title">Génération d'images ComfyUI</h3>
          <div class="grid-2">
            <div class="field">
              <label for="comfy-endpoint">URL du serveur ComfyUI</label>
              <input id="comfy-endpoint" class="input" type="url" required value="${escapeHtml(settings.comfyui?.endpoint || 'http://127.0.0.1:8188')}" />
            </div>
            <div class="field">
              <label for="comfy-res">Résolution de référence (base carrée)</label>
              <select id="comfy-res" class="select tabular">
                <option value="768" ${Number(settings.comfyui?.baseResolution) === 768 ? 'selected' : ''}>768 px (SD 1.5 / rapide)</option>
                <option value="1024" ${Number(settings.comfyui?.baseResolution || 1024) === 1024 ? 'selected' : ''}>1024 px (SDXL / Flux standard)</option>
                <option value="1280" ${Number(settings.comfyui?.baseResolution) === 1280 ? 'selected' : ''}>1280 px (Haute définition)</option>
              </select>
            </div>
          </div>
          <div class="field">
            <label for="comfy-negative">Prompt négatif par défaut</label>
            <input id="comfy-negative" class="input" type="text" value="${escapeHtml(settings.comfyui?.negativePrompt || '')}" />
          </div>
          <div class="field">
            <label for="comfy-workflow-default">Workflow par défaut (génération)</label>
            <select id="comfy-workflow-default" class="select">
              <option value="">Automatique (1er workflow du dossier sans référence)</option>
              ${workflowOptions}
            </select>
          </div>
          <div class="field">
            <label for="comfy-i2i-workflow">Workflow I2I / img2img par défaut (édition clic droit)</label>
            <select id="comfy-i2i-workflow" class="select">
              <option value="">Automatique (1er workflow avec LoadImage)</option>
              ${i2iWorkflowOptions}
            </select>
            <div class="meta-line">
              Bibliothèque partagée : les workflows sont des fichiers <code>.json</code> (export « API Format » de ComfyUI)
              dans le dossier <code>workflows/</code> de l'application. Prompt, négatif, dimensions et seed sont détectés
              automatiquement ; les jetons <code>%prompt%</code>, <code>%negative%</code>, <code>%width%</code>,
              <code>%height%</code>, <code>%seed%</code> restent acceptés. Un workflow contenant un nœud
              <code>LoadImage</code> permet l'img2img.
            </div>
          </div>
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
            <button type="button" id="btn-test-comfy" class="btn btn-sm">Tester ComfyUI</button>
          </div>
          <div id="comfy-test-status" class="status-banner" hidden></div>
        </section>

        <div class="modal-footer">
          <button type="button" class="btn" data-modal-cancel>Annuler</button>
          <button type="submit" class="btn btn-primary">Enregistrer les paramètres</button>
        </div>
      </form>
    `,
    onMount(dialog, close) {
      dialog.querySelector('[data-modal-cancel]')?.addEventListener('click', close);

      const llmStatus = dialog.querySelector('#llm-test-status');
      const comfyStatus = dialog.querySelector('#comfy-test-status');
      const modelsList = dialog.querySelector('#llm-models-list');

      dialog.querySelector('#btn-test-llm')?.addEventListener('click', async () => {
        llmStatus.hidden = false;
        llmStatus.className = 'status-banner';
        llmStatus.textContent = 'Test de connexion au serveur LLM en cours…';
        try {
          const res = await apiRequest('POST', '/api/ai/llm/test', {
            endpoint: dialog.querySelector('#llm-endpoint').value,
            apiKey: dialog.querySelector('#llm-apikey').value,
          });
          llmStatus.className = `status-banner ${res.ok ? 'is-ok' : 'is-error'}`;
          llmStatus.textContent = res.message;
          if (res.ok && res.models?.length) {
            modelsList.innerHTML = res.models
              .slice(0, 5)
              .map(
                (m) =>
                  `<button type="button" class="btn btn-sm" data-pick-model="${escapeHtml(m)}">${escapeHtml(m)}</button>`
              )
              .join('');
            modelsList.querySelectorAll('[data-pick-model]').forEach((btn) => {
              btn.addEventListener('click', () => {
                dialog.querySelector('#llm-model').value = btn.dataset.pickModel;
              });
            });
          }
        } catch (err) {
          llmStatus.className = 'status-banner is-error';
          llmStatus.textContent = err.message;
        }
      });

      dialog.querySelector('#btn-test-comfy')?.addEventListener('click', async () => {
        comfyStatus.hidden = false;
        comfyStatus.className = 'status-banner';
        comfyStatus.textContent = 'Vérification du serveur ComfyUI…';
        try {
          const res = await apiRequest('POST', '/api/ai/comfy/test', {
            endpoint: dialog.querySelector('#comfy-endpoint').value,
          });
          comfyStatus.className = `status-banner ${res.ok ? 'is-ok' : 'is-error'}`;
          comfyStatus.textContent = res.message;
        } catch (err) {
          comfyStatus.className = 'status-banner is-error';
          comfyStatus.textContent = err.message;
        }
      });

      dialog.querySelector('#ai-settings-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();

        try {
          await apiRequest('PUT', '/api/settings', {
            llm: {
              endpoint: dialog.querySelector('#llm-endpoint').value.trim(),
              model: dialog.querySelector('#llm-model').value.trim(),
              apiKey: dialog.querySelector('#llm-apikey').value,
              temperature: Number(dialog.querySelector('#llm-temp').value) || 0.7,
              vision: dialog.querySelector('#llm-vision').value || 'auto',
            },
            comfyui: {
              endpoint: dialog.querySelector('#comfy-endpoint').value.trim(),
              baseResolution: Number(dialog.querySelector('#comfy-res').value) || 1024,
              negativePrompt: dialog.querySelector('#comfy-negative').value,
              defaultWorkflowId: dialog.querySelector('#comfy-workflow-default').value || '',
              defaultI2iWorkflowId: dialog.querySelector('#comfy-i2i-workflow')?.value || '',
            },
          });
          showToast('Paramètres IA enregistrés.', 'success');
          close();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    },
  });
}
