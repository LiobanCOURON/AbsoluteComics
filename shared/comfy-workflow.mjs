/**
 * ComfyUI workflow (API format) — mapping detection and patching.
 *
 * An API-format workflow maps node ids ("3", "6", …) to { class_type, inputs }.
 * A "mapping" tells the app where to inject the generation parameters
 * (prompt, negative, width, height, seed, img2img reference image), addressed
 * as { node, input } — the same convention as ViewComfy / Comfy Deploy
 * ("6.inputs.text"). Detection walks the graph from the sampler node and can
 * be overridden per workflow in the workflows/*.json envelope.
 *
 * Files in the workflows/ folder are either:
 *  - a bare ComfyUI API export ("Save (API Format)"), used as-is with a fully
 *    auto-detected mapping, or
 *  - an envelope { name, description, workflow, mapping } produced by the app,
 *    where mapping overrides detected entries ({ prompt: { node, input }, … }).
 */

const SAMPLER_CLASS_RE = /^KSampler(Advanced)?$/;
// EmptyLatentImage, EmptySD3LatentImage, EmptyHunyuanLatentVideo, …
const LATENT_CLASS_RE = /^Empty[A-Za-z]*Latent/i;

export function detectWorkflowMapping(workflow) {
  const mapping = {
    prompt: null,
    negative: null,
    width: null,
    height: null,
    seed: null,
    loadImage: null,
    loadImages: [],
    output: null,
  };
  if (!workflow || typeof workflow !== 'object') return mapping;

  const entries = Object.entries(workflow).filter(
    ([, node]) => node && typeof node === 'object' && node.class_type
  );

  // Reference image inputs (img2img): every LoadImage node, ordered by the
  // encoder's images.image_N links when present, else by node id. Links may
  // pass through wrapper nodes (e.g. UnloadAllModels used as a pass-through
  // by ComfyUI's compare tool) — follow them up to a LoadImage.
  const loadImageById = new Map(
    entries.filter(([, n]) => n.class_type === 'LoadImage').map(([id]) => [id, true])
  );
  const refOrder = [];
  const encoderWithRefs = entries.find(
    ([, n]) => typeof n === 'object' && Object.keys(n.inputs || {}).some((k) => /^images\.image_\d+$/.test(k))
  );
  if (encoderWithRefs) {
    const refInputs = Object.keys(encoderWithRefs[1].inputs)
      .filter((k) => /^images\.image_\d+$/.test(k))
      .sort((a, b) => Number(a.split('_')[2]) - Number(b.split('_')[2]));
    for (const key of refInputs) {
      const target = resolveLinkToLoadImage(workflow, encoderWithRefs[1].inputs[key], loadImageById);
      if (target) refOrder.push(target);
    }
  }
  for (const [id] of entries.filter(([, n]) => n.class_type === 'LoadImage')) {
    if (!refOrder.includes(id)) refOrder.push(id);
  }
  mapping.loadImages = refOrder.map((node) => ({ node, input: 'image' }));
  if (refOrder.length > 0) mapping.loadImage = { node: refOrder[0], input: 'image' };

  // Output node: SaveImage (incl. SaveImageAdvanced) preferred, PreviewImage ok.
  const outputEntry =
    entries.find(([, n]) => String(n.class_type).startsWith('SaveImage')) ||
    entries.find(([, n]) => String(n.class_type).startsWith('PreviewImage'));
  if (outputEntry) mapping.output = { node: outputEntry[0] };

  // Seed: KSampler family first, then RandomNoise (SamplerCustomAdvanced chains).
  const samplerEntry = entries.find(([, n]) => SAMPLER_CLASS_RE.test(String(n.class_type)));
  if (samplerEntry) {
    const [samplerId, sampler] = samplerEntry;
    mapping.seed = {
      node: samplerId,
      input: sampler.class_type === 'KSamplerAdvanced' ? 'noise_seed' : 'seed',
    };
    mapping.prompt = textInputRef(workflow, sampler.inputs?.positive);
    mapping.negative = textInputRef(workflow, sampler.inputs?.negative);
  }
  if (!mapping.seed) {
    const noiseEntry = entries.find(
      ([, n]) => String(n.class_type).includes('RandomNoise') && n.inputs?.noise_seed !== undefined
    );
    if (noiseEntry) mapping.seed = { node: noiseEntry[0], input: 'noise_seed' };
  }

  // Prompt/negative: sampler links → named prompt/negative_prompt inputs
  // (e.g. TextEncodeQwenImage21) → first two CLIPTextEncode nodes.
  if (!mapping.prompt || !mapping.negative) {
    const named = entries.find(
      ([, n]) =>
        typeof n.inputs?.prompt === 'string' && typeof n.inputs?.negative_prompt === 'string'
    );
    if (named) {
      if (!mapping.prompt) mapping.prompt = { node: named[0], input: 'prompt' };
      if (!mapping.negative) mapping.negative = { node: named[0], input: 'negative_prompt' };
    }
  }
  if (!mapping.prompt || !mapping.negative) {
    const encoders = entries.filter(
      ([, n]) => String(n.class_type).startsWith('CLIPTextEncode') && n.inputs?.text !== undefined
    );
    if (!mapping.prompt && encoders[0]) mapping.prompt = { node: encoders[0][0], input: 'text' };
    if (!mapping.negative && encoders[1]) mapping.negative = { node: encoders[1][0], input: 'text' };
  }

  // Latent size, only when the latent is created empty (txt2img chains). The
  // link may go through switch nodes (ComfySwitchNode picks on_true/on_false)
  // or pass-through wrappers before reaching the Empty…Latent node.
  const latentRef = samplerEntry
    ? samplerEntry[1].inputs?.latent_image
    : entries.find(([, n]) => n.class_type === 'SamplerCustomAdvanced')?.[1].inputs?.latent_image;
  const latentDims = resolveEmptyLatentDimensions(workflow, latentRef);
  if (latentDims) {
    mapping.width = latentDims.width;
    mapping.height = latentDims.height;
  }

  return mapping;
}

/** Follows a latent link through switches and wrappers to an Empty…Latent node. */
function resolveEmptyLatentDimensions(workflow, linkRef, depth = 0) {
  if (!Array.isArray(linkRef) || depth > 3) return null;
  const nodeId = String(linkRef[0]);
  const node = workflow[nodeId];
  if (!node || typeof node !== 'object') return null;
  if (LATENT_CLASS_RE.test(String(node.class_type))) {
    return {
      width: node.inputs?.width !== undefined ? { node: nodeId, input: 'width' } : null,
      height: node.inputs?.height !== undefined ? { node: nodeId, input: 'height' } : null,
    };
  }
  const inputs = node.inputs || {};
  if (typeof inputs.switch === 'boolean') {
    const branch = inputs.switch ? inputs.on_true : inputs.on_false;
    const resolved = resolveEmptyLatentDimensions(workflow, branch, depth + 1);
    if (resolved) return resolved;
  }
  const keys = Object.keys(inputs);
  if (keys.length === 1) {
    return resolveEmptyLatentDimensions(workflow, inputs[keys[0]], depth + 1);
  }
  return null;
}

/** Follows a link (possibly through single-input wrapper nodes) to a LoadImage. */
function resolveLinkToLoadImage(workflow, linkRef, loadImageById, depth = 0) {
  if (!Array.isArray(linkRef) || depth > 3) return null;
  const nodeId = String(linkRef[0]);
  if (loadImageById.has(nodeId)) return nodeId;
  const node = workflow[nodeId];
  const inputKeys = node && node.inputs ? Object.keys(node.inputs) : [];
  if (inputKeys.length !== 1) return null;
  return resolveLinkToLoadImage(workflow, node.inputs[inputKeys[0]], loadImageById, depth + 1);
}

function textInputRef(workflow, linkRef) {
  if (!Array.isArray(linkRef) || linkRef.length < 1) return null;
  const nodeId = String(linkRef[0]);
  const node = workflow[nodeId];
  if (!node || typeof node !== 'object') return null;
  for (const inputName of ['text', 'prompt']) {
    if (node.inputs?.[inputName] !== undefined) return { node: nodeId, input: inputName };
  }
  return null;
}

/**
 * Merges stored overrides over detected entries. Overrides only replace
 * entries that point somewhere; pass null in an override slot to detach.
 */
export function mergeWorkflowMapping(detected, override) {
  const merged = { ...detected };
  if (!override || typeof override !== 'object') return merged;
  for (const key of Object.keys(merged)) {
    const value = override[key];
    if (value === undefined) continue;
    if (Array.isArray(value)) merged[key] = value.map((item) => ({ ...item }));
    else merged[key] = value && typeof value === 'object' ? { ...value } : value;
  }
  return merged;
}

/**
 * Patches a workflow (already %token%-substituted or not) with concrete
 * values. Missing mapping entries or nodes are silently skipped so that
 * workflows without, say, a LoadImage node still run in txt2img.
 */
export function applyWorkflowMapping(workflow, mapping, values) {
  const out = structuredClone(workflow);
  if (!out || typeof out !== 'object') return out;
  const sets = [];
  if (mapping?.prompt && values.prompt !== undefined) {
    sets.push([mapping.prompt, values.prompt]);
  }
  if (mapping?.negative && values.negative !== undefined) {
    sets.push([mapping.negative, values.negative]);
  }
  if (mapping?.width && values.width !== undefined) {
    sets.push([mapping.width, values.width]);
  }
  if (mapping?.height && values.height !== undefined) {
    sets.push([mapping.height, values.height]);
  }
  if (mapping?.seed && values.seed !== undefined) {
    sets.push([mapping.seed, values.seed]);
  }
  if (mapping?.loadImage && values.image) {
    sets.push([mapping.loadImage, values.image]);
  }
  if (mapping?.loadImages && Array.isArray(values.images) && values.images.length > 0) {
    // Zip each uploaded file name onto its LoadImage slot, in the detected
    // reference order (images.image_1, image_2, …).
    mapping.loadImages.slice(0, values.images.length).forEach((ref, i) => {
      if (ref && values.images[i]) sets.push([ref, values.images[i]]);
    });
  }
  for (const [ref, value] of sets) {
    const node = out[ref.node];
    if (!node || typeof node !== 'object' || !node.inputs) continue;
    node.inputs[ref.input] = value;
  }
  return out;
}

/** True when the JSON is a bare API export rather than an app envelope. */
export function isBareWorkflowJson(json) {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return false;
  return !json.workflow || typeof json.workflow !== 'object';
}

/** Reads either a bare API export or an app envelope into a common shape. */
export function parseWorkflowDocument(json, fallbackName = 'Workflow') {
  if (!json || typeof json !== 'object') {
    throw new Error('Workflow JSON invalide.');
  }
  if (isBareWorkflowJson(json)) {
    const hasNodes = Object.values(json).some(
      (node) => node && typeof node === 'object' && node.class_type
    );
    if (!hasNodes) {
      throw new Error('Workflow JSON invalide : aucun nœud API (class_type) trouvé.');
    }
    return { name: fallbackName, description: '', workflow: json, mapping: null };
  }
  if (!json.workflow || typeof json.workflow !== 'object') {
    throw new Error('Workflow JSON invalide : aucun graphe API trouvé.');
  }
  return {
    name: String(json.name || fallbackName),
    description: String(json.description || ''),
    workflow: json.workflow,
    mapping: json.mapping && typeof json.mapping === 'object' ? json.mapping : null,
  };
}

/** Serializes back to the app envelope (stable on-disk format). */
export function buildWorkflowDocument({ name, description, workflow, mapping }) {
  const doc = {
    name: String(name || 'Workflow'),
    description: String(description || ''),
    workflow,
  };
  if (mapping && typeof mapping === 'object' && Object.keys(mapping).length > 0) {
    doc.mapping = mapping;
  }
  return doc;
}
