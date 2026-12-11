/**
 * Computes ComfyUI-compatible pixel dimensions (multiples of 64) matching the
 * exact aspect ratio of the target comic panel within its page printable frame.
 */
export function computePanelComfyDimensions(panel, page, baseResolution = 1024) {
  const pageWidth = Number(page?.pageWidth || page?.page_width) || 1654;
  const pageHeight = Number(page?.pageHeight || page?.page_height) || 2339;
  const margin = Number(page?.margin) || 48;

  const contentWidth = Math.max(100, pageWidth - margin * 2);
  const contentHeight = Math.max(100, pageHeight - margin * 2);

  const panelW = Math.max(1, Number(panel?.w) || 50);
  const panelH = Math.max(1, Number(panel?.h) || 50);

  const realWidth = (panelW / 100) * contentWidth;
  const realHeight = (panelH / 100) * contentHeight;
  const ratio = realWidth / realHeight;

  const targetArea = Math.max(512 * 512, baseResolution * baseResolution);
  const idealWidth = Math.sqrt(targetArea * ratio);
  const idealHeight = idealWidth / ratio;

  const round64 = (val) => Math.max(512, Math.min(1536, Math.round(val / 64) * 64));

  const width = round64(idealWidth);
  const height = round64(idealHeight);

  let orientation = 'square';
  if (width > height) orientation = 'landscape';
  else if (height > width) orientation = 'portrait';

  return {
    width,
    height,
    ratio: Math.round(ratio * 1000) / 1000,
    orientation,
  };
}

export const DEFAULT_COMFY_WORKFLOW = {
  '3': {
    class_type: 'KSampler',
    inputs: {
      cfg: 7,
      denoise: 1,
      latent_image: ['5', 0],
      model: ['4', 0],
      negative: ['7', 0],
      positive: ['6', 0],
      sampler_name: 'euler',
      scheduler: 'normal',
      seed: '%seed%',
      steps: 24,
    },
  },
  '4': {
    class_type: 'CheckpointLoaderSimple',
    inputs: {
      ckpt_name: 'sd_xl_base_1.0.safetensors',
    },
  },
  '5': {
    class_type: 'EmptyLatentImage',
    inputs: {
      batch_size: 1,
      height: '%height%',
      width: '%width%',
    },
  },
  '6': {
    class_type: 'CLIPTextEncode',
    inputs: {
      clip: ['4', 1],
      text: '%prompt%',
    },
  },
  '7': {
    class_type: 'CLIPTextEncode',
    inputs: {
      clip: ['4', 1],
      text: '%negative%',
    },
  },
  '8': {
    class_type: 'VAEDecode',
    inputs: {
      samples: ['3', 0],
      vae: ['4', 2],
    },
  },
  '9': {
    class_type: 'SaveImage',
    inputs: {
      filename_prefix: 'AbsoluteComics',
      images: ['8', 0],
    },
  },
};

/**
 * Recursively injects %prompt%, %negative%, %width%, %height%, %seed% into a
 * ComfyUI API workflow JSON object, converting exact numeric tokens to numbers.
 */
export function injectComfyWorkflow(workflowTemplate, vars) {
  const prompt = String(vars?.prompt ?? '');
  const negative = String(vars?.negative ?? 'blurry, watermark, speech bubble, text, deformed');
  const width = Number(vars?.width) || 1024;
  const height = Number(vars?.height) || 1024;
  const seed = Number.isFinite(Number(vars?.seed)) ? Number(vars.seed) : Math.floor(Math.random() * 1e9);

  function transform(node) {
    if (Array.isArray(node)) {
      return node.map(transform);
    }
    if (node && typeof node === 'object') {
      const out = {};
      for (const [k, v] of Object.entries(node)) {
        out[k] = transform(v);
      }
      return out;
    }
    if (typeof node === 'string') {
      if (node === '%width%') return width;
      if (node === '%height%') return height;
      if (node === '%seed%') return seed;
      return node
        .replaceAll('%prompt%', prompt)
        .replaceAll('%negative%', negative)
        .replaceAll('%width%', String(width))
        .replaceAll('%height%', String(height))
        .replaceAll('%seed%', String(seed));
    }
    return node;
  }

  return transform(workflowTemplate);
}
