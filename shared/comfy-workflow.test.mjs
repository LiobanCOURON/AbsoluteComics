import test from 'node:test';
import assert from 'node:assert/strict';

import { DEFAULT_COMFY_WORKFLOW } from './comfy-math.mjs';
import {
  applyWorkflowMapping,
  buildWorkflowDocument,
  detectWorkflowMapping,
  isBareWorkflowJson,
  mergeWorkflowMapping,
  parseWorkflowDocument,
} from './comfy-workflow.mjs';

test('détecte le mapping du workflow SDXL par défaut', () => {
  const mapping = detectWorkflowMapping(DEFAULT_COMFY_WORKFLOW);
  assert.deepEqual(mapping.prompt, { node: '6', input: 'text' });
  assert.deepEqual(mapping.negative, { node: '7', input: 'text' });
  assert.deepEqual(mapping.width, { node: '5', input: 'width' });
  assert.deepEqual(mapping.height, { node: '5', input: 'height' });
  assert.deepEqual(mapping.seed, { node: '3', input: 'seed' });
  assert.deepEqual(mapping.output, { node: '9' });
  assert.equal(mapping.loadImage, null);
});

test('KSamplerAdvanced expose noise_seed comme seed', () => {
  const wf = {
    '10': {
      class_type: 'KSamplerAdvanced',
      inputs: {
        add_noise: true,
        noise_seed: ['5', 0],
        model: ['4', 0],
        positive: ['6', 0],
        negative: ['7', 0],
        latent_image: ['5', 0],
      },
    },
  };
  const mapping = detectWorkflowMapping(wf);
  assert.deepEqual(mapping.seed, { node: '10', input: 'noise_seed' });
});

test('img2img : latent encodé => pas de dimensions, LoadImage détecté', () => {
  const wf = {
    '3': {
      class_type: 'KSampler',
      inputs: {
        seed: 1,
        positive: ['6', 0],
        negative: ['7', 0],
        latent_image: ['20', 0],
        model: ['4', 0],
      },
    },
    '6': { class_type: 'CLIPTextEncode', inputs: { text: 'a', clip: ['4', 1] } },
    '7': { class_type: 'CLIPTextEncode', inputs: { text: 'b', clip: ['4', 1] } },
    '10': { class_type: 'LoadImage', inputs: { image: 'ref.png' } },
    '20': { class_type: 'VAEEncode', inputs: { pixels: ['30', 0], vae: ['4', 2] } },
    '30': { class_type: 'ImageScale', inputs: { image: ['10', 0], width: 512, height: 512 } },
  };
  const mapping = detectWorkflowMapping(wf);
  assert.deepEqual(mapping.loadImage, { node: '10', input: 'image' });
  assert.equal(mapping.width, null);
  assert.equal(mapping.height, null);
});

test('applique le mapping sans toucher les autres nœuds', () => {
  const mapping = detectWorkflowMapping(DEFAULT_COMFY_WORKFLOW);
  const out = applyWorkflowMapping(DEFAULT_COMFY_WORKFLOW, mapping, {
    prompt: 'panel of a harbor',
    negative: 'blurry',
    width: 768,
    height: 1152,
    seed: 42,
  });
  assert.equal(out['6'].inputs.text, 'panel of a harbor');
  assert.equal(out['7'].inputs.text, 'blurry');
  assert.equal(out['5'].inputs.width, 768);
  assert.equal(out['5'].inputs.height, 1152);
  assert.equal(out['3'].inputs.seed, 42);
  // Original untouched (deep clone)
  assert.equal(DEFAULT_COMFY_WORKFLOW['6'].inputs.text, '%prompt%');
});

test('mapping sans nœud présent ne lève pas d’erreur', () => {
  const out = applyWorkflowMapping(
    { '9': { class_type: 'SaveImage', inputs: { images: ['8', 0], filename_prefix: 'x' } } },
    { loadImage: { node: '404', input: 'image' } },
    { image: 'ref.png' }
  );
  assert.equal(out['404'], undefined);
  assert.equal(out['9'].inputs.filename_prefix, 'x');
});

test('fusion : les overrides remplacent la détection', () => {
  const detected = detectWorkflowMapping(DEFAULT_COMFY_WORKFLOW);
  const merged = mergeWorkflowMapping(detected, {
    prompt: { node: '99', input: 'text' },
  });
  assert.deepEqual(merged.prompt, { node: '99', input: 'text' });
  assert.deepEqual(merged.negative, detected.negative);
  // override null détache l'entrée
  const detached = mergeWorkflowMapping(detected, { width: null });
  assert.equal(detached.width, null);
});

test('parse un export API brut et une enveloppe', () => {
  assert.equal(isBareWorkflowJson(DEFAULT_COMFY_WORKFLOW), true);
  const bare = parseWorkflowDocument(DEFAULT_COMFY_WORKFLOW, 'export');
  assert.equal(bare.name, 'export');
  assert.equal(bare.mapping, null);

  const envelope = buildWorkflowDocument({
    name: 'Mon workflow',
    description: 'desc',
    workflow: DEFAULT_COMFY_WORKFLOW,
    mapping: { prompt: { node: '6', input: 'text' } },
  });
  assert.equal(isBareWorkflowJson(envelope), false);
  const parsed = parseWorkflowDocument(envelope, 'export');
  assert.equal(parsed.name, 'Mon workflow');
  assert.deepEqual(parsed.mapping, { prompt: { node: '6', input: 'text' } });

  assert.throws(() => parseWorkflowDocument('nope'), /invalide/i);
  assert.throws(() => parseWorkflowDocument({ foo: 'bar' }), /invalide/i);
});

test('chaîne complète : export brut sans jetons => valeurs injectées', () => {
  // Export typique de ComfyUI : valeurs concrètes, aucun jeton %…%.
  const export_ = {
    '3': {
      class_type: 'KSampler',
      inputs: {
        seed: 123456789,
        steps: 20,
        cfg: 8,
        sampler_name: 'euler',
        scheduler: 'normal',
        denoise: 1,
        model: ['4', 0],
        positive: ['6', 0],
        negative: ['7', 0],
        latent_image: ['5', 0],
      },
    },
    '4': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'sdxl.safetensors' } },
    '5': { class_type: 'EmptyLatentImage', inputs: { width: 1024, height: 1024, batch_size: 1 } },
    '6': { class_type: 'CLIPTextEncode', inputs: { text: 'old prompt', clip: ['4', 1] } },
    '7': { class_type: 'CLIPTextEncode', inputs: { text: 'old negative', clip: ['4', 1] } },
    '8': { class_type: 'VAEDecode', inputs: { samples: ['3', 0], vae: ['4', 2] } },
    '9': { class_type: 'SaveImage', inputs: { filename_prefix: 'ComfyUI', images: ['8', 0] } },
  };
  const mapping = detectWorkflowMapping(export_);
  const patched = applyWorkflowMapping(export_, mapping, {
    prompt: 'manga panel, rainy street',
    negative: 'text, watermark',
    width: 832,
    height: 1216,
    seed: 7,
  });
  assert.equal(patched['6'].inputs.text, 'manga panel, rainy street');
  assert.equal(patched['7'].inputs.text, 'text, watermark');
  assert.equal(patched['5'].inputs.width, 832);
  assert.equal(patched['5'].inputs.height, 1216);
  assert.equal(patched['3'].inputs.seed, 7);
  assert.equal(patched['3'].inputs.steps, 20, 'les autres réglages du sampler sont préservés');
});

// Structure fidèle au Qwen Image 2.1 turbo (2 refs) : ids de sous-graphe
// "459:xxx", RandomNoise pour le seed, TextEncodeQwenImage21 avec
// prompt/negative_prompt nommés, LoadImage reliés via pass-through
// UnloadAllModels, sortie SaveImageAdvanced.
const QWEN_2REF = {
  '459:451': { class_type: 'UNETLoader', inputs: { unet_name: 'qwen.safetensors', weight_dtype: 'default' } },
  '459:453': { class_type: 'CLIPLoader', inputs: { clip_name: 'qwen3vl.safetensors', type: 'qwen_image', device: 'default' } },
  '459:454': { class_type: 'VAELoader', inputs: { vae_name: 'qwen_vae.safetensors' } },
  '459:456': { class_type: 'EmptyLatentImage', inputs: { width: 1024, height: 1024, batch_size: 1 } },
  '459:457': { class_type: 'VAEDecode', inputs: { samples: ['459:505', 0], vae: ['459:454', 0] } },
  '459:468': { class_type: 'ComfySwitchNode', inputs: { switch: false, on_false: ['459:474', 2], on_true: ['459:456', 0] } },
  '459:469': { class_type: 'QwenImage21Cache', inputs: { device: 'auto', dtype: 'default', model: ['459:451', 0] } },
  '459:474': {
    class_type: 'TextEncodeQwenImage21',
    inputs: {
      prompt: '',
      negative_prompt: '',
      resolution: 0,
      clip: ['459:453', 0],
      'images.image_1': ['508', 0],
      'images.image_2': ['510', 0],
      vae: ['459:454', 0],
    },
  },
  '459:502': { class_type: 'ManualSigmas', inputs: { sigmas: '1.0, 0.9, 0' } },
  '459:503': { class_type: 'KSamplerSelect', inputs: { sampler_name: 'euler' } },
  '459:504': { class_type: 'RandomNoise', inputs: { noise_seed: 891836227295375 } },
  '459:505': {
    class_type: 'SamplerCustomAdvanced',
    inputs: {
      noise: ['459:504', 0],
      guider: ['459:507', 0],
      sampler: ['459:503', 0],
      sigmas: ['459:502', 0],
      latent_image: ['459:468', 0],
    },
  },
  '459:507': {
    class_type: 'CFGGuider',
    inputs: { cfg: 1, model: ['459:469', 0], positive: ['459:474', 0], negative: ['459:474', 1] },
  },
  '461': { class_type: 'SaveImageAdvanced', inputs: { filename_prefix: 'Qwen', format: 'png', images: ['509', 0] } },
  '470': { class_type: 'LoadImage', inputs: { image: 'temp_a.png [temp]' } },
  '508': { class_type: 'UnloadAllModels', inputs: { value: ['470', 0] } },
  '509': { class_type: 'UnloadAllModels', inputs: { value: ['459:457', 0] } },
  '510': { class_type: 'LoadImage', inputs: { image: 'temp_b.png [temp]' } },
};

test('Qwen 2-REF : sous-graphes, pass-through et ordre des références', () => {
  const mapping = detectWorkflowMapping(QWEN_2REF);
  // image_1 passe par le wrapper 508 jusqu'au LoadImage 470 ; image_2 direct (510).
  assert.deepEqual(mapping.loadImages, [
    { node: '470', input: 'image' },
    { node: '510', input: 'image' },
  ]);
  assert.deepEqual(mapping.loadImage, { node: '470', input: 'image' });
  assert.deepEqual(mapping.prompt, { node: '459:474', input: 'prompt' });
  assert.deepEqual(mapping.negative, { node: '459:474', input: 'negative_prompt' });
  assert.deepEqual(mapping.seed, { node: '459:504', input: 'noise_seed' });
  assert.deepEqual(mapping.output, { node: '461' });
  // Le latent vient du switch (sortie de l'encodeur) => pas de dimensions.
  assert.equal(mapping.width, null);
  assert.equal(mapping.height, null);
});

test('Qwen 2-REF : zip des deux images téléversées sur les deux slots', () => {
  const mapping = detectWorkflowMapping(QWEN_2REF);
  const out = applyWorkflowMapping(QWEN_2REF, mapping, {
    prompt: 'panel, two characters meeting',
    negative: 'text',
    images: ['ref_1.png', 'ref_2.png'],
  });
  assert.equal(out['470'].inputs.image, 'ref_1.png');
  assert.equal(out['510'].inputs.image, 'ref_2.png');
  assert.equal(out['459:474'].inputs.prompt, 'panel, two characters meeting');
  assert.equal(out['459:474'].inputs.negative_prompt, 'text');
  assert.equal(out['459:504'].inputs.noise_seed, 891836227295375, 'seed inchangé si non fourni');
});

test('Qwen 2-REF : une seule image remplit le premier slot seulement', () => {
  const mapping = detectWorkflowMapping(QWEN_2REF);
  const out = applyWorkflowMapping(QWEN_2REF, mapping, {
    images: ['only.png'],
  });
  assert.equal(out['470'].inputs.image, 'only.png');
  assert.equal(out['510'].inputs.image, 'temp_b.png [temp]');
});

test('Qwen gen : dimensions à travers le ComfySwitchNode (switch activé)', () => {
  const gen = {
    ...QWEN_2REF,
    '459:468': {
      class_type: 'ComfySwitchNode',
      inputs: { switch: true, on_false: ['459:474', 2], on_true: ['459:456', 0] },
    },
  };
  delete gen['470'];
  delete gen['508'];
  delete gen['510'];
  gen['459:474'].inputs['images.image_1'] = ['509', 0];
  const mapping = detectWorkflowMapping(gen);
  assert.deepEqual(mapping.width, { node: '459:456', input: 'width' });
  assert.deepEqual(mapping.height, { node: '459:456', input: 'height' });
  assert.equal(mapping.loadImages.length, 0);
  const patched = applyWorkflowMapping(gen, mapping, { width: 832, height: 1216 });
  assert.equal(patched['459:456'].inputs.width, 832);
  assert.equal(patched['459:456'].inputs.height, 1216);
});

test('fusion : loadImages (tableau) peut être surchargé', () => {
  const detected = detectWorkflowMapping(QWEN_2REF);
  const merged = mergeWorkflowMapping(detected, {
    loadImages: [
      { node: '510', input: 'image' },
      { node: '470', input: 'image' },
    ],
  });
  const out = applyWorkflowMapping(QWEN_2REF, merged, { images: ['a.png', 'b.png'] });
  assert.equal(out['510'].inputs.image, 'a.png');
  assert.equal(out['470'].inputs.image, 'b.png');
});
test('formate les node_errors de /prompt avec la classe du nœud', async () => {
  const { formatPromptValidationError } = await import('../storage/ai-connectors.mjs');
  const payload = {
    error: { type: 'prompt_outputs_failed_validation', message: 'Prompt outputs failed validation' },
    node_errors: {
      '4': {
        errors: [
          {
            type: 'exception_during_inner_evaluate',
            message: ' Prompt outputs failed validation ',
            details: '',
            exception_type: 'FileNotFoundError',
            exception_message: "Checkpoint 'sd_xl_base_1.0.safetensors' not found",
          },
        ],
      },
    },
  };
  const message = formatPromptValidationError(payload, DEFAULT_COMFY_WORKFLOW);
  assert.ok(message.includes('nœud 4 (CheckpointLoaderSimple)'), message);
  assert.ok(message.includes('exception_during_inner_evaluate'), message);
  assert.ok(message.includes('sd_xl_base_1.0.safetensors'), message);
  // Nœud inconnu du workflow : pas de classe, mais id conservé
  const unknown = formatPromptValidationError(
    { node_errors: { 99: { errors: [{ type: 'value_not_in_list' }] } } },
    DEFAULT_COMFY_WORKFLOW
  );
  assert.ok(unknown.includes('nœud 99'), unknown);
});
