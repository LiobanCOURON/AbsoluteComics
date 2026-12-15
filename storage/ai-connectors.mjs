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
import {
  parseChatSlashCommand,
  resolveDirectQwenWorkflowId,
} from '../shared/chat-commands.mjs';

const VISION_MODEL_INCLUDE_RE =
  /(?:^|[-_/:.])(vl|vision|multimodal|llava|bakllava|moondream|minicpm[-_.]?v|internvl|cogvlm|pixtral|molmo|janus|smolvlm|qvq|deepseek[-_.]?vl|kimi[-_.]?vl|granite[-_.]?vision|phi[-_.]?(?:3\.5[-_.]?vision|4[-_.]?multimodal))|\b(gemma[-_.]?[34]|qwen[23](?:\.\d+)?[-_.]?vl|qwen3\.5|llama[-_.]?3\.2[-_.]?.*vision|llama[-_.]?4|mistral[-_.]?small[-_.]?3\.[12]|gpt[-_.]?4o|gpt[-_.]?4\.1|gpt[-_.]?4\.5|gpt[-_.]?5|o[134](?:[-_.]|$)|claude[-_.]?[34]|gemini)/i;
const VISION_MODEL_EXCLUDE_RE =
  /(?:gemma[-_.]?3[-_.:]?1b\b|[-_/:]coder\b|deepseek[-_.]?r1\b|text[-_.]?only)/i;

const MAX_MEDIA_BYTES_FOR_LLM = 12 * 1024 * 1024;
const MAX_SNAPSHOT_DATA_URL_CHARS = 10_000_000;
const MAX_TOOL_ITERATIONS = 5;

function cleanBaseUrl(url) {
  const raw = String(url || '').trim().replace(/\/+$/, '');
  if (!raw) return '';
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error('URL du serveur IA invalide.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Seuls les protocoles http:// et https:// sont autorisés pour les serveurs IA.');
  }
  return parsed.toString().replace(/\/+$/, '');
}

function buildAuthHeaders(apiKey) {
  const headers = { 'Content-Type': 'application/json' };
  if (apiKey && String(apiKey).trim()) {
    headers.Authorization = `Bearer ${String(apiKey).trim()}`;
  }
  return headers;
}

/**
 * Determines whether the configured LLM should receive multimodal image_url payloads.
 * Supports explicit override (`enabled` / `disabled`) or model-name auto-detection.
 */
export function isLlmVisionCompatible(llmConfig) {
  const mode = String(llmConfig?.vision || 'auto').trim().toLowerCase();
  if (mode === 'enabled' || mode === 'true' || mode === 'on') return true;
  if (mode === 'disabled' || mode === 'false' || mode === 'off') return false;
  const model = String(llmConfig?.model || '').trim();
  if (!model) return false;
  if (VISION_MODEL_EXCLUDE_RE.test(model)) return false;
  return VISION_MODEL_INCLUDE_RE.test(model);
}

function mimeFromFilePath(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.gif') return 'image/gif';
  return 'image/png';
}

function isPathInsideBase(candidatePath, baseDir) {
  if (!baseDir) return false;
  const resolvedBase = path.resolve(baseDir);
  const resolvedCandidate = path.resolve(candidatePath);
  return resolvedCandidate.startsWith(resolvedBase + path.sep);
}

/**
 * Reads a stored media asset from disk and returns a base64 data URL,
 * strictly enforcing directory confinement.
 */
export async function loadMediaAsDataUrl(storage, assetId) {
  if (!storage || !assetId) return null;
  const asset = storage.getMediaAsset(assetId);
  if (!asset) return null;

  const rawPath = storage.getMediaAssetPath?.(assetId);
  if (!rawPath) return null;
  const resolved = path.resolve(rawPath);

  const allowedBases = [
    storage.imagesDir,
    storage.baseRoot ? path.join(storage.baseRoot, 'images') : null,
    storage.baseRoot ? path.join(storage.baseRoot, 'seed-assets') : null,
  ].filter(Boolean);

  if (!allowedBases.some((base) => isPathInsideBase(resolved, base))) {
    throw new Error('Chemin de média non autorisé.');
  }

  let stat;
  try {
    stat = await fs.promises.stat(resolved);
  } catch {
    return null;
  }
  if (!stat.isFile() || stat.size > MAX_MEDIA_BYTES_FOR_LLM) {
    return null;
  }

  const buffer = await fs.promises.readFile(resolved);
  const mimeType = mimeFromFilePath(resolved);
  return {
    asset,
    mimeType,
    dataUrl: `data:${mimeType};base64,${buffer.toString('base64')}`,
  };
}

export function sanitizePageSnapshots(rawSnapshots) {
  const out = {};
  if (!rawSnapshots || typeof rawSnapshots !== 'object' || Array.isArray(rawSnapshots)) {
    return out;
  }
  const entries = Object.entries(rawSnapshots).slice(0, 16);
  for (const [key, value] of entries) {
    const pageNum = Number.parseInt(key, 10);
    if (!Number.isInteger(pageNum) || pageNum < 1 || pageNum > 999) continue;
    if (typeof value !== 'string' || value.length > MAX_SNAPSHOT_DATA_URL_CHARS) continue;
    if (!/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(value)) continue;
    out[String(pageNum)] = value;
  }
  return out;
}

function stripImagesFromMessages(messages) {
  const cleaned = [];
  for (const msg of messages) {
    if (!Array.isArray(msg.content)) {
      cleaned.push(msg);
      continue;
    }
    const textParts = msg.content
      .filter((part) => part?.type === 'text' && typeof part.text === 'string')
      .map((part) => part.text);
    const hasImages = msg.content.some((part) => part?.type === 'image_url');
    const joined = textParts.join('\n').trim();
    if (!joined && hasImages) {
      cleaned.push({
        ...msg,
        content: '[Image jointe ignorée car ce modèle ne supporte pas la vision.]',
      });
    } else {
      cleaned.push({
        ...msg,
        content: hasImages
          ? `${joined}\n[Note : une image était jointe mais ce modèle fonctionne en texte seul.]`.trim()
          : joined,
      });
    }
  }
  return cleaned;
}

function isToolsRejectedError(status, errText) {
  if (status !== 400 && status !== 422) return false;
  return /\btools?\b|\bfunction[_ ]?call|\btool_choice\b|does not support tools/i.test(errText);
}

function isVisionRejectedError(status, errText) {
  if (status !== 400 && status !== 422) return false;
  return /image|vision|multimodal|image_url|content.*string|expected.*string|cannot read/i.test(
    errText
  );
}

async function requestChatCompletion(endpoint, apiKey, payload, { timeoutMs = 90000 } = {}) {
  const doFetch = async (bodyObj) => {
    let res;
    try {
      res = await fetch(`${endpoint}/chat/completions`, {
        method: 'POST',
        headers: buildAuthHeaders(apiKey),
        body: JSON.stringify(bodyObj),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      throw new Error(`Impossible de joindre le serveur LLM (${endpoint}) : ${err.message}.`);
    }
    if (res.ok) {
      return { ok: true, data: await res.json(), usedVisionFallback: false, usedToolsFallback: false };
    }
    const errText = await res.text().catch(() => '');
    return { ok: false, status: res.status, errText };
  };

  let currentBody = { ...payload };
  let usedVisionFallback = false;
  let usedToolsFallback = false;

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const attemptRes = await doFetch(currentBody);
    if (attemptRes.ok) {
      return {
        data: attemptRes.data,
        usedVisionFallback,
        usedToolsFallback,
      };
    }

    const { status, errText } = attemptRes;
    if (currentBody.tools && isToolsRejectedError(status, errText)) {
      const nextBody = { ...currentBody };
      delete nextBody.tools;
      delete nextBody.tool_choice;
      currentBody = nextBody;
      usedToolsFallback = true;
      continue;
    }
    if (
      Array.isArray(currentBody.messages) &&
      currentBody.messages.some((m) => Array.isArray(m.content)) &&
      isVisionRejectedError(status, errText)
    ) {
      currentBody = {
        ...currentBody,
        messages: stripImagesFromMessages(currentBody.messages),
      };
      usedVisionFallback = true;
      continue;
    }

    throw new Error(`Erreur LLM HTTP ${status} : ${errText.slice(0, 260)}`);
  }

  throw new Error('Erreur LLM : le serveur a refusé la requête après repli de compatibilité.');
}

export async function testLlmConnection(llmConfig) {
  let endpoint;
  try {
    endpoint = cleanBaseUrl(llmConfig?.endpoint);
  } catch (err) {
    return { ok: false, models: [], message: err.message };
  }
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
  const visionCompatible = isLlmVisionCompatible(llmConfig);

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
    userPrompt = `Rédige un prompt détaillé en anglais naturel et fluide (sans guillemets, 1 paragraphe, sans tags booru ni pondérations) pour Qwen Image 2.1 / ComfyUI décrivant cette case ou retouche de ${preset.label}. Indique le médium et style graphique adapté (${preset.grayscale ? 'black and white Japanese manga ink and halftone screentones' : 'clean comic book line art and atmospheric colors'}), le cadrage, les personnages/actions, la lumière et le décor. N'inclus aucun texte ni bulle.\nConsigne / description : ${payload?.scriptText || payload?.instruction || ''}`;
  } else {
    userPrompt = String(payload?.instruction || '');
  }

  const userContent =
    visionCompatible && payload?.referenceMediaDataUrl
      ? [
          { type: 'text', text: userPrompt },
          { type: 'image_url', image_url: { url: payload.referenceMediaDataUrl } },
        ]
      : userPrompt;

  const { data } = await requestChatCompletion(
    endpoint,
    llmConfig?.apiKey,
    {
      model,
      temperature,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userContent },
      ],
    },
    { timeoutMs: 60000 }
  );

  const content = data?.choices?.[0]?.message?.content?.trim() || '';

  if (mode === 'scene_breakdown') {
    const parsed = extractJsonBlock(content);
    if (parsed && Array.isArray(parsed.panels)) {
      return { mode, raw: content, panels: parsed.panels };
    }
  }

  return { mode, text: content };
}

/**
 * OpenAI-compatible function tools exposed to the unified studio chatbot.
 */
export function buildChatTools() {
  return [
    {
      type: 'function',
      function: {
        name: 'view_page',
        description:
          "Inspecte une planche (page) du projet par son numéro (1, 2, 3…). Retourne les métadonnées structurées de la planche (titre, dimensions, cases triées par sortOrder, scripts, prompts d'image, médias assignés, bulles de dialogue) ET joint l'image rendue de la planche si le modèle LLM supporte la vision. Utilisez cet outil dès que vous devez voir, analyser, relire ou vérifier la cohérence visuelle d'une planche.",
        parameters: {
          type: 'object',
          properties: {
            pageNumber: {
              type: 'integer',
              description:
                'Numéro de la planche à inspecter (ex: 1, 2, 3). Si omis, inspecte la planche actuellement ouverte.',
            },
          },
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'set_panel_prompt',
        description:
          "Enregistre le prompt d'image (et optionnellement la description narrative scriptText) sur une case existante sans lancer ComfyUI. Utilisez cet outil lorsque l'auteur souhaite rédiger, améliorer ou préparer un prompt sans générer tout de suite l'image.",
        parameters: {
          type: 'object',
          properties: {
            pageNumber: {
              type: 'integer',
              description: 'Numéro de la planche (par défaut la planche active).',
            },
            panelNumber: {
              type: 'integer',
              description:
                'Numéro d’ordre de la case sur la planche (sortOrder: 1, 2, 3…). Par défaut la case sélectionnée.',
            },
            imagePrompt: {
              type: 'string',
              description: 'Prompt visuel en anglais naturel optimisé pour Qwen Image 2.1.',
            },
            scriptText: {
              type: 'string',
              description: 'Description narrative en français (optionnel).',
            },
          },
          required: ['imagePrompt'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'generate_panel_image',
        description:
          "Génère une illustration via ComfyUI pour une case cible, l'applique directement sur la case et l'ajoute comme vignette dans le chat. RÈGLES IMPORTANTES POUR LE PARAMÈTRE `prompt` (optimisé pour Qwen Image 2.1) : écrivez uniquement en **anglais naturel et fluide** (phrases descriptives claires et complètes, sans liste de tags façon Danbooru/Booru, sans pondérations entre parenthèses du type `(word:1.3)` et sans jetons `masterpiece, best quality`). Structurez le prompt en décrivant clairement : 1) le médium et le style graphique exact adapté au format du projet (ex. `Clean Franco-Belgian ligne claire comic illustration with crisp ink contours and rich atmospheric colors` ou `Black and white Japanese manga ink illustration with dynamic brushwork and halftone screentones`), 2) le cadrage et l'angle de caméra (`wide establishing shot`, `low-angle medium shot`, `dramatic close-up`), 3) le ou les sujets, vêtements, posture, action et expression faciale, 4) le décor, l'éclairage, l'ambiance et la palette de couleurs. Spécifiez explicitement l'absence totale de bulles et de texte (`no speech bubbles, no text, no captions, no panel borders`).",
        parameters: {
          type: 'object',
          properties: {
            prompt: {
              type: 'string',
              description:
                'Prompt descriptif en anglais naturel pour Qwen Image 2.1 (phrases fluides, style, cadrage, sujet, action, décor, lumière, sans texte ni bulles).',
            },
            negativePrompt: {
              type: 'string',
              description: 'Éléments à éviter (optionnel, complète les défauts du projet).',
            },
            pageNumber: {
              type: 'integer',
              description: 'Numéro de la planche cible (par défaut la planche active).',
            },
            panelNumber: {
              type: 'integer',
              description:
                'Numéro d’ordre de la case cible (sortOrder: 1, 2, 3…). Par défaut la case sélectionnée.',
            },
            useContextReference: {
              type: 'boolean',
              description:
                "Mettre à true uniquement si l'utilisateur demande d'utiliser l'image attachée en contexte comme référence img2img.",
            },
          },
          required: ['prompt'],
        },
      },
    },
  ];
}

function resolvePageByNumber(workspace, pageNumber, fallbackPageNumber = 1) {
  const targetNum = Number.isInteger(Number(pageNumber)) && Number(pageNumber) > 0
    ? Number(pageNumber)
    : Number(fallbackPageNumber) || workspace.pages[0]?.pageNumber || 1;
  return (
    workspace.pages.find((p) => Number(p.pageNumber) === targetNum) ||
    workspace.pages[0] ||
    null
  );
}

function resolvePanelTarget(workspace, page, panelNumber, fallbackPanelId = null) {
  if (!page) return null;
  const pagePanels = workspace.panels
    .filter((p) => p.pageId === page.id)
    .sort((a, b) => a.sortOrder - b.sortOrder);

  if (Number.isInteger(Number(panelNumber)) && Number(panelNumber) > 0) {
    const byOrder = pagePanels.find((p) => Number(p.sortOrder) === Number(panelNumber));
    if (byOrder) return byOrder;
  }
  if (fallbackPanelId) {
    const byId = pagePanels.find((p) => p.id === fallbackPanelId);
    if (byId) return byId;
  }
  return pagePanels[0] || null;
}

function summarizePageForTool(workspace, page) {
  const chapter = workspace.chapters.find((c) => c.id === page.chapterId) || null;
  const assetById = new Map(workspace.mediaAssets.map((m) => [m.id, m]));
  const pagePanels = workspace.panels
    .filter((p) => p.pageId === page.id)
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((panel) => {
      const asset = panel.mediaId ? assetById.get(panel.mediaId) : null;
      return {
        panelNumber: panel.sortOrder,
        panelId: panel.id,
        shape: panel.shape || 'rect',
        scriptText: panel.scriptText || '',
        imagePrompt: panel.imagePrompt || '',
        hasImage: Boolean(panel.mediaId),
        mediaTitle: asset?.title || null,
        layerCount: Array.isArray(panel.imageLayers) ? panel.imageLayers.length : 0,
      };
    });
  const pageBubbles = workspace.bubbles
    .filter((b) => b.pageId === page.id)
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((bubble) => {
      const ownerPanel = workspace.panels.find((p) => p.id === bubble.panelId);
      return {
        type: bubble.type,
        speaker: bubble.speaker || '',
        text: bubble.text || '',
        panelNumber: ownerPanel?.sortOrder || null,
      };
    });

  return {
    pageNumber: page.pageNumber,
    title: page.title,
    chapterTitle: chapter?.title || '',
    widthPx: page.widthPx,
    heightPx: page.heightPx,
    panelCount: pagePanels.length,
    panels: pagePanels,
    bubbles: pageBubbles,
  };
}

function parseToolArguments(rawArgs) {
  if (!rawArgs) return {};
  if (typeof rawArgs === 'object' && !Array.isArray(rawArgs)) return rawArgs;
  try {
    const parsed = JSON.parse(String(rawArgs));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function normalizeToolCalls(rawToolCalls) {
  if (!Array.isArray(rawToolCalls)) return [];
  return rawToolCalls.map((tc, index) => ({
    id: tc?.id || `call_${index + 1}`,
    type: 'function',
    function: {
      name: String(tc?.function?.name || ''),
      arguments:
        typeof tc?.function?.arguments === 'string'
          ? tc.function.arguments
          : JSON.stringify(tc?.function?.arguments || {}),
    },
  }));
}

/**
 * Executes a unified multi-turn project chat with LLM tool calling (`view_page`,
 * `set_panel_prompt`, `generate_panel_image`) and multimodal vision support.
 *
 * When the model invokes `view_page` on a page whose rendered snapshot is not yet
 * supplied and the model is vision-compatible, pauses cleanly and returns
 * `{ status: 'needs_page_renders', requestedPages, resumeState }` so the browser
 * canvas compositor can render the exact page(s) and immediately resume.
 */
export async function runProjectChatWithLlm(storage, settings, payload = {}) {
  const llmConfig = settings?.llm || {};
  const comfyConfig = settings?.comfyui || {};

  const projectId = String(payload.projectId || '').trim();
  const workspace = storage.getProjectWorkspace(projectId);
  if (!workspace) {
    throw new Error('Projet introuvable.');
  }

  const activePageNumber = Number(payload.activePageNumber) || workspace.pages[0]?.pageNumber || 1;
  const selectedPanelId = payload.selectedPanelId || null;
  const contextMediaId = payload.contextMediaId || null;

  // Direct slash commands (`/generate ...`, `/edit ...`) bypass the LLM and
  // pass the exact user text straight to Qwen 2.1 via ComfyUI.
  if (!payload.resumeState) {
    const slashCmd = parseChatSlashCommand(payload.message);
    if (slashCmd) {
      if (!slashCmd.prompt) {
        throw new Error(
          `Indiquez votre texte après /${slashCmd.command} (ex. /${slashCmd.command} Wide cinematic comic panel...).`
        );
      }
      const activePage = resolvePageByNumber(workspace, activePageNumber);
      const target = resolvePanelTarget(workspace, activePage, null, selectedPanelId);
      if (!activePage || !target) {
        throw new Error(
          'Sélectionnez ou créez une case sur la planche avant d’utiliser /generate ou /edit.'
        );
      }

      const isEdit = slashCmd.command === 'edit';
      const fallbackLayerMediaId =
        Array.isArray(target.imageLayers) && target.imageLayers.length > 0
          ? target.imageLayers[target.imageLayers.length - 1].mediaId
          : null;
      const refMediaId = isEdit ? contextMediaId || target.mediaId || fallbackLayerMediaId || null : null;
      if (isEdit && !refMediaId) {
        throw new Error(
          'Aucune image source trouvée pour /edit : sélectionnez une case illustrée ou lancez « Éditer avec IA » depuis un média.'
        );
      }

      const workflowId = resolveDirectQwenWorkflowId(
        storage.listWorkflows(),
        comfyConfig,
        slashCmd.command
      );
      storage.updatePanel(target.id, { imagePrompt: slashCmd.prompt });
      const genRes = await generatePanelImageWithComfy(storage, comfyConfig, {
        projectId,
        pageId: activePage.id,
        panelId: target.id,
        prompt: slashCmd.prompt,
        workflowId,
        referenceMediaId: refMediaId || undefined,
        preferImg2Img: isEdit,
      });

      const variation = {
        mediaId: genRes.asset.id,
        relativePath: genRes.asset.relativePath,
        label: `P${activePage.pageNumber} · Case ${target.sortOrder} · ${genRes.dimensions.width}×${genRes.dimensions.height}`,
      };
      return {
        status: 'done',
        reply: isEdit
          ? `Édition directe Qwen 2.1 appliquée sur la case ${target.sortOrder} (Planche ${activePage.pageNumber}).`
          : `Illustration générée directement via Qwen 2.1 sur la case ${target.sortOrder} (Planche ${activePage.pageNumber}).`,
        variations: [variation],
        targetPanelId: target.id,
        toolEvents: [
          {
            tool: 'direct_qwen_command',
            command: slashCmd.command,
            ok: true,
            pageNumber: activePage.pageNumber,
            panelNumber: target.sortOrder,
            mediaId: genRes.asset.id,
            workflowId: workflowId || null,
          },
        ],
        visionUsed: false,
      };
    }
  }

  const endpoint = cleanBaseUrl(llmConfig.endpoint);
  if (!endpoint) {
    throw new Error('Configurez d’abord l’URL du serveur LLM dans Paramètres IA.');
  }

  const visionCompatible = isLlmVisionCompatible(llmConfig);
  const snapshots = sanitizePageSnapshots(payload.pageSnapshots);
  const allowClientRenderRequest = payload.allowClientRenderRequest !== false;
  const preferImg2Img = Boolean(payload.preferImg2Img && contextMediaId);
  const model = llmConfig.model || 'llama3.1:8b';
  const temperature = Number(llmConfig.temperature ?? 0.7);
  const preset = getFormatPreset(workspace.project.format || 'bd');

  let messages;
  let iterations = 0;
  let generatedVariations = [];
  let lastTargetPanelId = selectedPanelId;
  let toolEvents = [];
  let visionUsed = false;
  let pendingToolCallsToRun = null;

  if (payload.resumeState && Array.isArray(payload.resumeState.messages)) {
    messages = payload.resumeState.messages.slice();
    iterations = Number(payload.resumeState.iterations) || 0;
    generatedVariations = Array.isArray(payload.resumeState.generatedVariations)
      ? payload.resumeState.generatedVariations.slice()
      : [];
    lastTargetPanelId = payload.resumeState.lastTargetPanelId || selectedPanelId;
    toolEvents = Array.isArray(payload.resumeState.toolEvents)
      ? payload.resumeState.toolEvents.slice()
      : [];
    visionUsed = Boolean(payload.resumeState.visionUsed);
    pendingToolCallsToRun = Array.isArray(payload.resumeState.pendingToolCalls)
      ? normalizeToolCalls(payload.resumeState.pendingToolCalls)
      : null;
  } else {
    const userMessage = String(payload.message || '').trim();
    if (!userMessage) {
      throw new Error('Écrivez un message pour l’assistant.');
    }

    const activePage = resolvePageByNumber(workspace, activePageNumber);
    const activePanel = resolvePanelTarget(workspace, activePage, null, selectedPanelId);
    const contextMediaData = contextMediaId
      ? await loadMediaAsDataUrl(storage, contextMediaId).catch(() => null)
      : null;

    const pageListSummary = workspace.pages
      .map((p) => `P${p.pageNumber}${p.title ? ` (${p.title})` : ''}`)
      .join(', ');

    let systemPrompt = [
      `Tu es l'assistant de co-création de bande dessinée du studio pour le projet « ${workspace.project.title} ».`,
      `Format : ${preset.label} (${preset.description}).`,
      workspace.project.synopsis ? `Synopsis : ${workspace.project.synopsis}` : '',
      `Planches du projet (${workspace.pages.length}) : ${pageListSummary || 'aucune'}.`,
      activePage
        ? `Planche actuellement ouverte à l'écran : Planche ${activePage.pageNumber}${activePanel ? ` · Case sélectionnée : Case ${activePanel.sortOrder}` : ''}.`
        : '',
      visionCompatible
        ? 'Capacité vision : ACTIVE. Tu peux inspecter visuellement les images fournies et appeler `view_page` pour regarder n’importe quelle planche.'
        : 'Capacité vision : TEXTE SEUL (modèle non multimodal ou vision désactivée). L’outil `view_page` te fournira la description textuelle complète des cases, prompts et dialogues.',
      'Tu disposes des outils `view_page`, `set_panel_prompt` et `generate_panel_image`.',
      'Comportement attendu :',
      '- Si l’utilisateur pose une question éditoriale ou scénaristique, réponds directement en français de façon claire et concise.',
      '- Si l’utilisateur mentionne ou demande de regarder/analyser une planche (ou la planche courante), appelle `view_page` avec son numéro.',
      '- Si l’utilisateur demande de préparer ou modifier un prompt sans générer tout de suite, utilise `set_panel_prompt` avec un prompt en anglais naturel adapté à Qwen Image 2.1.',
      '- Si l’utilisateur demande de créer, dessiner, générer ou refaire l’illustration d’une case, appelle `generate_panel_image` avec un prompt descriptif complet en anglais naturel (style adapté au projet, cadrage, sujet, action, décor, lumière, sans bulles ni texte).',
      '- Ne mentionne jamais de coordonnées X/Y ou de placement automatique.',
    ]
      .filter(Boolean)
      .join('\n');

    if (contextMediaData?.asset) {
      systemPrompt += `\nImage de référence attachée en contexte : "${contextMediaData.asset.title}" (${contextMediaData.asset.relativePath}). Prompt d'origine : ${contextMediaData.asset.prompt || 'non renseigné'}.`;
      if (preferImg2Img) {
        systemPrompt +=
          '\nMode ÉDITION I2I (img2img) ACTIF sur cette image : si l’auteur demande une modification, retouche ou variation de cette image, appelle `generate_panel_image` avec `useContextReference: true` (actif par défaut) pour lancer le workflow I2I sur cette image source.';
      }
    }

    const skipId = payload.skipMessageId || null;
    const recentHistory = (workspace.chatMessages || [])
      .filter((m) => m.id !== skipId && (m.role === 'user' || m.role === 'assistant'))
      .slice(-10)
      .map((m) => {
        let text = String(m.text || '');
        if (m.role === 'assistant' && Array.isArray(m.variations) && m.variations.length > 0) {
          const labels = m.variations.map((v) => v.label || v.relativePath).join(', ');
          text += `\n[Illustrations générées : ${labels}]`;
        }
        return { role: m.role, content: text };
      });

    const userContent =
      visionCompatible && contextMediaData?.dataUrl
        ? [
            { type: 'text', text: userMessage },
            { type: 'image_url', image_url: { url: contextMediaData.dataUrl } },
          ]
        : userMessage;

    if (visionCompatible && contextMediaData?.dataUrl) {
      visionUsed = true;
    }

    messages = [
      { role: 'system', content: systemPrompt },
      ...recentHistory,
      { role: 'user', content: userContent },
    ];
  }

  async function executeToolCallsBatch(toolCalls) {
    const freshWorkspace = storage.getProjectWorkspace(projectId) || workspace;
    const attachedImages = [];

    for (const call of toolCalls) {
      const fnName = call.function?.name;
      const args = parseToolArguments(call.function?.arguments);
      let resultObj;

      if (fnName === 'view_page') {
        const page = resolvePageByNumber(freshWorkspace, args.pageNumber, activePageNumber);
        if (!page) {
          resultObj = { ok: false, error: 'Aucune planche disponible dans ce projet.' };
        } else {
          const summary = summarizePageForTool(freshWorkspace, page);
          const snapDataUrl = snapshots[String(page.pageNumber)] || null;
          if (visionCompatible && snapDataUrl) {
            visionUsed = true;
            attachedImages.push({
              pageNumber: page.pageNumber,
              title: page.title,
              dataUrl: snapDataUrl,
            });
          }
          resultObj = {
            ok: true,
            ...summary,
            visualAttached: Boolean(visionCompatible && snapDataUrl),
          };
          toolEvents.push({
            tool: 'view_page',
            pageNumber: page.pageNumber,
            visualAttached: Boolean(visionCompatible && snapDataUrl),
          });
        }
      } else if (fnName === 'set_panel_prompt') {
        const page = resolvePageByNumber(freshWorkspace, args.pageNumber, activePageNumber);
        const target = resolvePanelTarget(
          freshWorkspace,
          page,
          args.panelNumber,
          lastTargetPanelId
        );
        const imagePrompt = String(args.imagePrompt || '').trim();
        if (!page || !target) {
          resultObj = { ok: false, error: 'Planche ou case cible introuvable.' };
        } else if (!imagePrompt) {
          resultObj = { ok: false, error: 'Le paramètre imagePrompt est requis.' };
        } else {
          const patch = { imagePrompt };
          if (typeof args.scriptText === 'string' && args.scriptText.trim()) {
            patch.scriptText = args.scriptText.trim();
          }
          const updated = storage.updatePanel(target.id, patch);
          lastTargetPanelId = updated.id;
          resultObj = {
            ok: true,
            pageNumber: page.pageNumber,
            panelNumber: updated.sortOrder,
            panelId: updated.id,
            imagePrompt: updated.imagePrompt,
          };
          toolEvents.push({
            tool: 'set_panel_prompt',
            pageNumber: page.pageNumber,
            panelNumber: updated.sortOrder,
          });
        }
      } else if (fnName === 'generate_panel_image') {
        const page = resolvePageByNumber(freshWorkspace, args.pageNumber, activePageNumber);
        const target = resolvePanelTarget(
          freshWorkspace,
          page,
          args.panelNumber,
          lastTargetPanelId
        );
        const imagePrompt = String(args.prompt || '').trim();
        if (!page || !target) {
          resultObj = { ok: false, error: 'Planche ou case cible introuvable.' };
        } else if (!imagePrompt) {
          resultObj = { ok: false, error: 'Le paramètre prompt est requis.' };
        } else {
          // Always save the refined prompt on the panel before calling ComfyUI.
          storage.updatePanel(target.id, { imagePrompt });
          lastTargetPanelId = target.id;
          try {
            const shouldUseContextRef =
              Boolean(contextMediaId) &&
              (args.useContextReference === true ||
                (preferImg2Img && args.useContextReference !== false));
            const genRes = await generatePanelImageWithComfy(storage, comfyConfig, {
              projectId,
              pageId: page.id,
              panelId: target.id,
              prompt: imagePrompt,
              negativePrompt: args.negativePrompt ? String(args.negativePrompt) : undefined,
              referenceMediaId: shouldUseContextRef ? contextMediaId : undefined,
              preferImg2Img: shouldUseContextRef || preferImg2Img,
            });
            const variation = {
              mediaId: genRes.asset.id,
              relativePath: genRes.asset.relativePath,
              label: `P${page.pageNumber} · Case ${target.sortOrder} · ${genRes.dimensions.width}×${genRes.dimensions.height}`,
            };
            generatedVariations.push(variation);
            resultObj = {
              ok: true,
              pageNumber: page.pageNumber,
              panelNumber: target.sortOrder,
              panelId: target.id,
              dimensions: genRes.dimensions,
              asset: {
                id: genRes.asset.id,
                relativePath: genRes.asset.relativePath,
                title: genRes.asset.title,
              },
            };
            toolEvents.push({
              tool: 'generate_panel_image',
              ok: true,
              pageNumber: page.pageNumber,
              panelNumber: target.sortOrder,
              mediaId: genRes.asset.id,
            });
          } catch (err) {
            resultObj = {
              ok: false,
              savedPrompt: imagePrompt,
              pageNumber: page.pageNumber,
              panelNumber: target.sortOrder,
              error: err.message,
            };
            toolEvents.push({
              tool: 'generate_panel_image',
              ok: false,
              pageNumber: page.pageNumber,
              panelNumber: target.sortOrder,
              error: err.message,
            });
          }
        }
      } else {
        resultObj = { ok: false, error: `Outil inconnu : ${fnName}` };
      }

      messages.push({
        role: 'tool',
        tool_call_id: call.id,
        content: JSON.stringify(resultObj),
      });
    }

    // Attach visual snapshots in a `role: 'user'` message so OpenAI-compatible servers
    // (Ollama, LM Studio, llama.cpp) accept image_url parts cleanly alongside tool results.
    if (attachedImages.length > 0) {
      const contentParts = [
        {
          type: 'text',
          text:
            attachedImages.length === 1
              ? `Voici le rendu visuel complet de la planche ${attachedImages[0].pageNumber}${attachedImages[0].title ? ` (« ${attachedImages[0].title} »)` : ''} demandé via view_page :`
              : `Voici les rendus visuels des planches demandées (${attachedImages.map((a) => `P${a.pageNumber}`).join(', ')}) :`,
        },
        ...attachedImages.map((img) => ({
          type: 'image_url',
          image_url: { url: img.dataUrl },
        })),
      ];
      messages.push({ role: 'user', content: contentParts });
    }
  }

  if (pendingToolCallsToRun && pendingToolCallsToRun.length > 0) {
    await executeToolCallsBatch(pendingToolCallsToRun);
    iterations += 1;
  }

  const tools = buildChatTools();

  while (iterations <= MAX_TOOL_ITERATIONS) {
    const canOfferTools = iterations < MAX_TOOL_ITERATIONS;
    const { data, usedVisionFallback } = await requestChatCompletion(
      endpoint,
      llmConfig.apiKey,
      {
        model,
        temperature,
        messages,
        ...(canOfferTools ? { tools, tool_choice: 'auto' } : {}),
      },
      { timeoutMs: 120000 }
    );

    if (usedVisionFallback) {
      visionUsed = false;
    }

    const choiceMsg = data?.choices?.[0]?.message || {};
    const toolCalls = normalizeToolCalls(choiceMsg.tool_calls);

    if (!canOfferTools || toolCalls.length === 0) {
      const reply = String(choiceMsg.content || '').trim() ||
        (generatedVariations.length > 0
          ? `Illustration générée (${generatedVariations.map((v) => v.label).join(', ')}).`
          : 'Action terminée.');

      return {
        status: 'done',
        reply,
        variations: generatedVariations,
        targetPanelId: lastTargetPanelId,
        toolEvents,
        visionUsed,
      };
    }

    messages.push({
      role: 'assistant',
      content: choiceMsg.content ?? '',
      tool_calls: toolCalls,
    });

    if (visionCompatible && allowClientRenderRequest) {
      const missingPages = [];
      for (const tc of toolCalls) {
        if (tc.function?.name !== 'view_page') continue;
        const args = parseToolArguments(tc.function.arguments);
        const targetPage = resolvePageByNumber(workspace, args.pageNumber, activePageNumber);
        if (targetPage && !snapshots[String(targetPage.pageNumber)]) {
          if (!missingPages.includes(targetPage.pageNumber)) {
            missingPages.push(targetPage.pageNumber);
          }
        }
      }
      if (missingPages.length > 0) {
        return {
          status: 'needs_page_renders',
          requestedPages: missingPages,
          resumeState: {
            messages,
            pendingToolCalls: toolCalls,
            iterations,
            generatedVariations,
            lastTargetPanelId,
            toolEvents,
            visionUsed,
          },
        };
      }
    }

    await executeToolCallsBatch(toolCalls);
    iterations += 1;
  }

  return {
    status: 'done',
    reply: 'Traitement terminé.',
    variations: generatedVariations,
    targetPanelId: lastTargetPanelId,
    toolEvents,
    visionUsed,
  };
}

export async function testComfyConnection(comfyConfig) {
  let endpoint;
  try {
    endpoint = cleanBaseUrl(comfyConfig?.endpoint);
  } catch (err) {
    return { ok: false, message: err.message };
  }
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
    preferImg2Img,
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

  const requestedRefs = (Array.isArray(referenceMediaIds) ? referenceMediaIds : [referenceMediaId])
    .filter((id) => id !== undefined && id !== null && String(id).trim() !== '');

  // Resolve the workflow — always from the shared workflows/ folder:
  // explicit choice → I2I workflow when reference image(s) / preferImg2Img are active
  // → settings default → first workflow without LoadImage slots → first available.
  let workflowDef = null;
  if (workflowId) {
    workflowDef = storage.getWorkflow(workflowId);
    if (!workflowDef) {
      throw new Error(`Workflow « ${workflowId} » introuvable dans le dossier workflows/.`);
    }
  } else if (requestedRefs.length > 0 || preferImg2Img) {
    const neededCount = Math.max(1, requestedRefs.length);
    const available = storage.listWorkflows().filter((w) => !w.error);
    const i2iWantedId = comfyConfig?.defaultI2iWorkflowId;
    if (i2iWantedId) {
      const candidate = storage.getWorkflow(i2iWantedId);
      const candMeta = available.find((w) => w.id === i2iWantedId);
      if (candidate && (candMeta?.loadImageCount || 0) >= neededCount) {
        workflowDef = candidate;
      }
    }
    if (!workflowDef) {
      const matching = available.filter((w) => w.loadImageCount === neededCount);
      const exactNamed =
        matching.find((w) => /i2i|img2img|edit/i.test(`${w.id} ${w.name}`)) || matching[0];
      const fallbackI2i = exactNamed || available.find((w) => w.loadImageCount >= neededCount);
      if (fallbackI2i) {
        workflowDef = storage.getWorkflow(fallbackI2i.id);
      }
    }
    if (!workflowDef) {
      const defaultWanted = comfyConfig?.defaultWorkflowId
        ? storage.getWorkflow(comfyConfig.defaultWorkflowId)
        : null;
      const defaultMeta = defaultWanted
        ? available.find((w) => w.id === defaultWanted.id)
        : null;
      if (defaultWanted && (defaultMeta?.loadImageCount || 0) >= neededCount) {
        workflowDef = defaultWanted;
      }
    }
    if (!workflowDef) {
      throw new Error(
        'Aucun workflow I2I (img2img avec nœud LoadImage) disponible dans workflows/ : ajoutez un workflow I2I ComfyUI ou configurez-le dans Paramètres IA.'
      );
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
