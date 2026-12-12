import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { computePanelComfyDimensions, injectComfyWorkflow } from '../shared/comfy-math.mjs';
import {
  detectWorkflowMapping,
  mergeWorkflowMapping,
  applyWorkflowMapping,
} from '../shared/comfy-workflow.mjs';
import { getFormatPreset } from '../shared/formats.mjs';

function cleanBaseUrl(url) {
  return String(url || '').trim().replace(/\/+$/, '');
}

function buildAuthHeaders(apiKey) {
  const headers = { 'Content-Type': 'application/json' };
  if (apiKey && String(apiKey).trim()) {
    headers.Authorization = `Bearer ${String(apiKey).trim()}`;
  }
  return headers;
}

export async function testLlmConnection(llmConfig) {
  const endpoint = cleanBaseUrl(llmConfig?.endpoint);
  if (!endpoint) {
    return { ok: false, models: [], message: 'URL du serveur LLM manquante.' };
  }

  try {
    const res = await fetch(`${endpoint}/models`, {
      method: 'GET',
      headers: buildAuthHeaders(llmConfig?.apiKey),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      return {
        ok: false,
        models: [],
        message: `Le serveur LLM a répondu avec le statut HTTP ${res.status}.`,
      };
    }
    const payload = await res.json();
    const models = Array.isArray(payload?.data)
      ? payload.data.map((m) => m.id).filter(Boolean)
      : [];
    return {
      ok: true,
      models,
      message: models.length
        ? `Connexion réussie (${models.length} modèle${models.length > 1 ? 's' : ''} détecté${models.length > 1 ? 's' : ''}).`
        : 'Connexion réussie au serveur compatible OpenAI.',
    };
  } catch (err) {
    return {
      ok: false,
      models: [],
      message: `Serveur LLM inaccessible à ${endpoint} (${err.message}). Vérifiez qu’Ollama, LM Studio ou llama.cpp est démarré.`,
    };
  }
}

export async function generateWithLlm(llmConfig, payload) {
  const endpoint = cleanBaseUrl(llmConfig?.endpoint);
  if (!endpoint) {
    throw new Error('Configurez d’abord l’URL du serveur LLM dans Paramètres IA.');
  }

  const preset = getFormatPreset(payload?.format || 'bd');
  const mode = payload?.mode || 'scene_breakdown';
  const model = llmConfig?.model || 'llama3.1:8b';
  const temperature = Number(llmConfig?.temperature ?? 0.7);

  let systemPrompt =
    `Tu es uniquement un assistant de rédaction et de prompting pour bande dessinée (tu ne places aucun élément ni coordonnée sur la planche). Format cible : ${preset.label} (${preset.description}). Réponds en français sauf pour les prompts d'image (en anglais).`;

  if (payload?.referenceMedia) {
    const ref = payload.referenceMedia;
    systemPrompt += ` Référence image en contexte système : "${ref.title}" (fichier : ${ref.relativePath}, catégorie : ${ref.category}). Prompt d'origine de cette image : ${ref.prompt || 'non renseigné'}.`;
  }

  let userPrompt = '';

  if (mode === 'scene_breakdown') {
    const count = Math.max(2, Math.min(8, Number(payload?.panelCount) || 4));
    systemPrompt +=
      ' Retourne strictement un JSON valide de la forme {"panels":[{"scriptText":"...","imagePrompt":"...","dialogueSuggestion":"..."}]}.';
    userPrompt = `Propose des descriptions et prompts pour ${count} cases de ${preset.label} (sans aucune coordonnée ni placement).\nSynopsis du projet : ${payload?.synopsis || ''}\nConsigne de l'auteur : ${payload?.instruction || ''}`;
  } else if (mode === 'rewrite_dialogue') {
    userPrompt = `Reformule et améliore ce dialogue de case pour qu'il soit naturel, percutant et concis dans une bulle de ${preset.label}. Donne uniquement le texte final.\nContexte visuel : ${payload?.scriptText || ''}\nTexte actuel : ${payload?.dialogue || ''}\nConsigne : ${payload?.instruction || 'Plus fluide et vivant'}`;
  } else if (mode === 'image_prompt') {
    userPrompt = `Rédige un prompt détaillé en anglais (sans guillemets, 1 paragraphe) pour un modèle de génération d'images (SDXL/Flux dans ComfyUI) décrivant cette case ou retouche de ${preset.label}. Indique le cadrage, le style graphique adapté (${preset.grayscale ? 'black and white Japanese manga ink and halftone screentones' : 'clean comic book line art and atmospheric colors'}), la lumière et l'action. N'inclus aucun texte ni bulle.\nConsigne / description : ${payload?.scriptText || payload?.instruction || ''}`;
  } else {
    userPrompt = String(payload?.instruction || '');
  }

  let res;
  try {
    res = await fetch(`${endpoint}/chat/completions`, {
      method: 'POST',
      headers: buildAuthHeaders(llmConfig?.apiKey),
      body: JSON.stringify({
        model,
        temperature,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
      }),
      signal: AbortSignal.timeout(60000),
    });
  } catch (err) {
    throw new Error(
      `Impossible de joindre le serveur LLM (${endpoint}) : ${err.message}.`
    );
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Erreur LLM HTTP ${res.status} : ${errText.slice(0, 200)}`);
  }

  const data = await res.json();
  const content = data?.choices?.[0]?.message?.content?.trim() || '';

  if (mode === 'scene_breakdown') {
    const parsed = extractJsonBlock(content);
    if (parsed && Array.isArray(parsed.panels)) {
      return { mode, raw: content, panels: parsed.panels };
    }
  }

  return { mode, text: content };
}

export async function testComfyConnection(comfyConfig) {
  const endpoint = cleanBaseUrl(comfyConfig?.endpoint);
  if (!endpoint) {
    return { ok: false, message: 'URL du serveur ComfyUI manquante.' };
  }

  try {
    const res = await fetch(`${endpoint}/system_stats`, {
      method: 'GET',
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) {
      return { ok: false, message: `ComfyUI a répondu avec le statut HTTP ${res.status}.` };
    }
    const stats = await res.json();
    const device = stats?.devices?.[0]?.name || 'GPU/CPU local';
    return {
      ok: true,
      device,
      message: `ComfyUI prêt (${device}).`,
    };
  } catch (err) {
    return {
      ok: false,
      message: `ComfyUI inaccessible à ${endpoint} (${err.message}). Lancez ComfyUI localement pour générer des planches.`,
    };
  }
}

/**
 * Uploads a project media asset as a ComfyUI input image (img2img reference).
 * Returns the server-side file name to set on the LoadImage node.
 */
async function uploadComfyInputImage(endpoint, storage, asset) {
  const filePath = storage.getMediaAssetPath(asset.id);
  if (!filePath || !fs.existsSync(filePath)) {
    throw new Error(`Fichier média introuvable sur le disque : ${asset.relativePath}`);
  }
  const buffer = await fs.promises.readFile(filePath);
  const ext = path.extname(filePath).toLowerCase();
  const mimeType =
    ext === '.jpg' || ext === '.jpeg'
      ? 'image/jpeg'
      : ext === '.webp'
      ? 'image/webp'
      : 'image/png';

  const form = new FormData();
  form.append('image', new Blob([buffer], { type: mimeType }), path.basename(filePath));
  form.append('overwrite', 'true');
  form.append('type', 'input');

  let res;
  try {
    res = await fetch(`${endpoint}/upload/image`, {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(30000),
    });
  } catch (err) {
    throw new Error(`Envoi de l’image de référence impossible (${err.message}).`);
  }
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Échec /upload/image (${res.status}) : ${errText.slice(0, 200)}`);
  }
  const json = await res.json();
  if (!json?.name) {
    throw new Error('ComfyUI n’a pas retourné le nom du fichier téléversé.');
  }
  return json.name;
}

export async function generatePanelImageWithComfy(
  storage,
  comfyConfig,
  {
    projectId,
    pageId,
    panelId,
    prompt,
    negativePrompt,
    seed,
    baseResolution,
    workflowId,
    referenceMediaId,
    referenceMediaIds,
  }
) {
  const endpoint = cleanBaseUrl(comfyConfig?.endpoint);
  if (!endpoint) {
    throw new Error('Configurez d’abord l’URL ComfyUI dans Paramètres IA.');
  }

  const workspace = storage.getProjectWorkspace(projectId);
  if (!workspace) throw new Error('Projet introuvable.');

  const page = workspace.pages.find((p) => p.id === pageId);
  const panel = workspace.panels.find((p) => p.id === panelId);
  if (!page || !panel) throw new Error('Planche ou case introuvable.');

  // Resolve the workflow — always from the shared workflows/ folder:
  // explicit choice → settings default → first workflow of the folder without
  // reference slots (generation-style) → first available. No hidden fallback
  // to any built-in workflow.
  let workflowDef = null;
  if (workflowId) {
    workflowDef = storage.getWorkflow(workflowId);
    if (!workflowDef) {
      throw new Error(`Workflow « ${workflowId} » introuvable dans le dossier workflows/.`);
    }
  } else {
    const wantedId = comfyConfig?.defaultWorkflowId;
    if (wantedId) workflowDef = storage.getWorkflow(wantedId);
    if (!workflowDef) {
      const available = storage.listWorkflows().filter((w) => !w.error);
      const pick = available.find((w) => w.loadImageCount === 0) || available[0];
      if (pick) workflowDef = storage.getWorkflow(pick.id);
    }
  }
  if (!workflowDef) {
    throw new Error(
      'Aucun workflow disponible : ajoutez des fichiers JSON (format API ComfyUI) dans le dossier workflows/.'
    );
  }
  const workflowTemplate = workflowDef.workflow;

  const detected = detectWorkflowMapping(workflowTemplate);
  const mapping = mergeWorkflowMapping(detected, workflowDef?.mapping);

  const dims = computePanelComfyDimensions(
    panel,
    page,
    Number(baseResolution || comfyConfig?.baseResolution || 1024)
  );

  const finalSeed =
    seed !== undefined && seed !== null && String(seed).trim() !== ''
      ? Number(seed)
      : Math.floor(Math.random() * 2147483647);

  // img2img: upload the reference media(s) as ComfyUI input images. A
  // workflow with N LoadImage nodes expects exactly N references, in the
  // detected order (images.image_1, image_2, …).
  const requestedRefs = (Array.isArray(referenceMediaIds) ? referenceMediaIds : [referenceMediaId])
    .filter((id) => id !== undefined && id !== null && String(id).trim() !== '');
  let referenceImageNames = [];
  if (requestedRefs.length > 0) {
    const refSlots = Array.isArray(mapping.loadImages) && mapping.loadImages.length
      ? mapping.loadImages
      : mapping.loadImage
      ? [mapping.loadImage]
      : [];
    if (refSlots.length === 0) {
      throw new Error(
        'Ce workflow n’a pas de nœud LoadImage : impossible d’envoyer des images de référence.'
      );
    }
    if (requestedRefs.length !== refSlots.length) {
      throw new Error(
        `Ce workflow attend ${refSlots.length} image${refSlots.length > 1 ? 's' : ''} de référence (${requestedRefs.length} fournie${requestedRefs.length > 1 ? 's' : ''}).`
      );
    }
    for (const refId of requestedRefs) {
      const refAsset = storage.getMediaAsset(refId);
      if (!refAsset) throw new Error('Média de référence introuvable.');
      referenceImageNames.push(await uploadComfyInputImage(endpoint, storage, refAsset));
    }
  }

  // 1) Legacy %token% substitution (hand-authored templates), then
  // 2) mapping patch (auto-detected + overrides), which wins where both apply.
  let workflow = injectComfyWorkflow(workflowTemplate, {
    prompt: String(prompt || panel.imagePrompt || panel.scriptText || 'comic book panel'),
    negative: String(negativePrompt || panel.negativePrompt || comfyConfig?.negativePrompt || ''),
    width: dims.width,
    height: dims.height,
    seed: finalSeed,
  });
  workflow = applyWorkflowMapping(workflow, mapping, {
    prompt: String(prompt || panel.imagePrompt || panel.scriptText || 'comic book panel'),
    negative: String(negativePrompt || panel.negativePrompt || comfyConfig?.negativePrompt || ''),
    width: dims.width,
    height: dims.height,
    seed: finalSeed,
    image: referenceImageNames[0] || null,
    images: referenceImageNames,
  });

  if (!mapping.output) {
    throw new Error(
      'Ce workflow n’a aucun nœud SaveImage/PreviewImage : impossible de récupérer l’image générée.'
    );
  }

  const clientId = crypto.randomUUID();
  let queueRes;
  try {
    queueRes = await fetch(`${endpoint}/prompt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: workflow, client_id: clientId }),
      signal: AbortSignal.timeout(15000),
    });
  } catch (err) {
    throw new Error(`ComfyUI inaccessible (${endpoint}) : ${err.message}`);
  }

  if (!queueRes.ok) {
    const errText = await queueRes.text().catch(() => '');
    let payload = null;
    try {
      payload = JSON.parse(errText);
    } catch {
      // Non-JSON error body: keep the raw text below.
    }
    if (queueRes.status === 400 && payload?.node_errors) {
      throw new Error(
        `ComfyUI a refusé le workflow : ${formatPromptValidationError(payload, workflow)}`
      );
    }
    throw new Error(`Erreur ComfyUI /prompt (${queueRes.status}) : ${errText.slice(0, 400)}`);
  }

  const queueJson = await queueRes.json();
  const promptId = queueJson.prompt_id;
  if (!promptId) {
    throw new Error('ComfyUI n’a pas retourné d’identifiant de tâche.');
  }

  // Poll /history/{prompt_id} up to 120s
  const deadline = Date.now() + 120000;
  let outputImageMeta = null;

  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    const histRes = await fetch(`${endpoint}/history/${encodeURIComponent(promptId)}`, {
      signal: AbortSignal.timeout(10000),
    });
    if (!histRes.ok) continue;
    const histJson = await histRes.json();
    const entry = histJson?.[promptId];
    if (!entry?.outputs) continue;

    for (const nodeOut of Object.values(entry.outputs)) {
      if (Array.isArray(nodeOut?.images) && nodeOut.images.length > 0) {
        outputImageMeta = nodeOut.images[0];
        break;
      }
    }
    if (outputImageMeta) break;
  }

  if (!outputImageMeta) {
    throw new Error('Délai dépassé en attendant l’image générée par ComfyUI.');
  }

  const viewUrl = new URL(`${endpoint}/view`);
  viewUrl.searchParams.set('filename', outputImageMeta.filename);
  if (outputImageMeta.subfolder) viewUrl.searchParams.set('subfolder', outputImageMeta.subfolder);
  viewUrl.searchParams.set('type', outputImageMeta.type || 'output');

  const imgRes = await fetch(viewUrl, { signal: AbortSignal.timeout(15000) });
  if (!imgRes.ok) {
    throw new Error(`Impossible de télécharger l’image depuis ComfyUI (${imgRes.status}).`);
  }

  const arrayBuf = await imgRes.arrayBuffer();
  const mimeType = imgRes.headers.get('content-type') || 'image/png';

  const asset = storage.saveMediaAsset({
    projectId,
    pageNumber: page.pageNumber,
    category: 'panel',
    title: `Case ${panel.sortOrder} · P${page.pageNumber}`,
    prompt: String(prompt || panel.imagePrompt || ''),
    width: dims.width,
    height: dims.height,
    buffer: Buffer.from(arrayBuf),
    mimeType,
    fileName: outputImageMeta.filename,
  });

  const updatedPanel = storage.updatePanel(panelId, {
    mediaId: asset.id,
    imagePrompt: String(prompt || panel.imagePrompt || ''),
    negativePrompt: String(negativePrompt || panel.negativePrompt || ''),
    seed: finalSeed,
    imageFit: 'cover',
  });

  return {
    asset,
    panel: updatedPanel,
    dimensions: dims,
  };
}

/**
 * Turns ComfyUI's /prompt 400 node_errors into a readable French message:
 * « <message global> · nœud 4 (CheckpointLoaderSimple) : exception_during_inner_evaluate — <détail> ».
 * Node ids are resolved against the submitted workflow to name the class.
 */
export function formatPromptValidationError(payload, workflow) {
  const parts = [];
  const generic = payload?.error?.message || payload?.error?.type;
  if (generic) parts.push(String(generic));
  const nodeErrors = payload?.node_errors || {};
  for (const [nodeId, nodeError] of Object.entries(nodeErrors).slice(0, 4)) {
    const classType = workflow?.[nodeId]?.class_type || workflow?.[String(nodeId)]?.class_type;
    const label = classType ? `nœud ${nodeId} (${classType})` : `nœud ${nodeId}`;
    const errors = Array.isArray(nodeError?.errors) ? nodeError.errors : [];
    const detail = errors
      .map((e) =>
        [e?.type, e?.message, e?.details, e?.exception_message]
          .filter(Boolean)
          .map(String)
          .join(' — ')
      )
      .filter(Boolean)
      .join(' | ');
    parts.push(`${label} : ${detail || 'erreur de validation'}`);
  }
  const message = parts.join(' · ');
  return message.length > 900 ? `${message.slice(0, 900)}…` : message;
}

function extractJsonBlock(text) {
  try {
    return JSON.parse(text);
  } catch {
    const match = text.match(/\{[\s\S]*\}/);
    if (!match) return null;
    try {
      return JSON.parse(match[0]);
    } catch {
      return null;
    }
  }
}
