/**
 * Compositing layers for a panel ("couches d'image").
 *
 * A panel keeps its base image (media_id + fit/zoom/offset fields, used by the
 * AI edit flows) and may stack any number of additional images on top of it —
 * e.g. a character cut-out (transparent PNG) over a background. The layer
 * list is stored as JSON in panels.image_layers; the array order IS the
 * stacking order (index 0 = bottom, last = top).
 *
 * Each layer reuses the base image rendering model, so the atelier and the
 * export compositor share the same math:
 *   - fit:    'contain' (default) or 'cover' — how the image fills the panel box;
 *   - zoom:   free scale factor (LAYER_ZOOM_MIN..LAYER_ZOOM_MAX), 1 = box-fitted;
 *   - offsetX/offsetY: object-position offset in the same units as the base
 *     image (rendered as object-position 50% + offset/2), so dragging a layer
 *     in the atelier matches the exported page exactly.
 *
 * PNG transparency (alpha channel) is preserved end-to-end: files are stored
 * verbatim, rendered as <img>/drawImage over the panel paper, and exported
 * with alpha-aware encoders.
 */

export const MAX_PANEL_LAYERS = 24;
export const LAYER_ZOOM_MIN = 0.15;
export const LAYER_ZOOM_MAX = 4;
export const LAYER_OFFSET_LIMIT = 260;

function clampZoom(zoom) {
  const n = Number(zoom);
  if (!Number.isFinite(n)) return 1;
  return Math.round(Math.min(LAYER_ZOOM_MAX, Math.max(LAYER_ZOOM_MIN, n)) * 100) / 100;
}

function clampOffset(offset) {
  const n = Number(offset);
  if (!Number.isFinite(n)) return 0;
  return Math.round(Math.min(LAYER_OFFSET_LIMIT, Math.max(-LAYER_OFFSET_LIMIT, n)) * 10) / 10;
}

/** Validates one raw layer object; returns null when unusable. */
export function sanitizePanelLayer(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const mediaId = String(raw.mediaId || '').trim();
  if (!mediaId) return null;
  const fit = raw.fit === 'cover' ? 'cover' : 'contain';
  return {
    id: String(raw.id || '').trim() || null, // filled by sanitizePanelLayers
    mediaId,
    fit,
    zoom: clampZoom(raw.zoom ?? 1),
    offsetX: clampOffset(raw.offsetX ?? 0),
    offsetY: clampOffset(raw.offsetY ?? 0),
  };
}

/**
 * Normalises a raw layer list (from IPC payload or DB JSON):
 * drops invalid entries and unknown excess beyond MAX_PANEL_LAYERS, clamps
 * numbers, guarantees stable ids. Returns a new array; never mutates input.
 */
export function sanitizePanelLayers(rawList) {
  if (!Array.isArray(rawList)) return [];
  const out = [];
  for (const raw of rawList) {
    const layer = sanitizePanelLayer(raw);
    if (!layer) continue;
    layer.id = layer.id || `lyr_${out.length + 1}_${Date.now().toString(36)}`;
    if (out.some((existing) => existing.id === layer.id)) continue; // dedupe ids
    out.push(layer);
    if (out.length >= MAX_PANEL_LAYERS) break;
  }
  return out;
}

/** Parses the DB JSON column into a validated layer array. */
export function parsePanelLayers(json) {
  if (!json) return [];
  try {
    const parsed = JSON.parse(json);
    return Array.isArray(parsed) ? sanitizePanelLayers(parsed) : [];
  } catch {
    return [];
  }
}

/** Serialises a validated layer array for the DB JSON column. */
export function formatPanelLayers(layers) {
  return JSON.stringify(sanitizePanelLayers(layers));
}

/** Returns the list with the layer id removed (used when a media is deleted). */
export function removeLayerByMediaId(layers, mediaId) {
  return (layers || []).filter((layer) => layer.mediaId !== mediaId);
}

/**
 * Computes the unclipped drawn rectangle { x, y, w, h, centerX, centerY, baseW, baseH, zoom }
 * of an image inside a panel box (boxW × boxH), using a unified center-offset + zoom model:
 *   - at zoom = 1, 'contain' fits the image inside the box and 'cover' covers it;
 *   - zoom scales around the image center (0.15× .. 4×);
 *   - offsetX / offsetY shift the image center linearly as a percentage of boxW / boxH
 *     (0 = centered, +25 = shifted right/down by 25% of box size), regardless of zoom or fit.
 */
export function computeImageBoxRect(
  boxW,
  boxH,
  imgW,
  imgH,
  { fit = 'contain', zoom = 1, offsetX = 0, offsetY = 0 } = {}
) {
  const safeBoxW = Math.max(1, Number(boxW) || 1);
  const safeBoxH = Math.max(1, Number(boxH) || 1);
  const safeImgW = Math.max(1, Number(imgW) || safeBoxW);
  const safeImgH = Math.max(1, Number(imgH) || safeBoxH);
  const safeZoom = clampZoom(zoom ?? 1);
  const safeOffX = clampOffset(offsetX ?? 0);
  const safeOffY = clampOffset(offsetY ?? 0);

  const imgRatio = safeImgW / safeImgH;
  const boxRatio = safeBoxW / safeBoxH;

  let baseW;
  let baseH;
  if (fit === 'contain') {
    if (imgRatio > boxRatio) {
      baseW = safeBoxW;
      baseH = baseW / imgRatio;
    } else {
      baseH = safeBoxH;
      baseW = baseH * imgRatio;
    }
  } else {
    if (imgRatio > boxRatio) {
      baseH = safeBoxH;
      baseW = baseH * imgRatio;
    } else {
      baseW = safeBoxW;
      baseH = baseW / imgRatio;
    }
  }

  const drawW = baseW * safeZoom;
  const drawH = baseH * safeZoom;
  const centerX = safeBoxW * (0.5 + safeOffX / 100);
  const centerY = safeBoxH * (0.5 + safeOffY / 100);

  return {
    x: centerX - drawW / 2,
    y: centerY - drawH / 2,
    w: drawW,
    h: drawH,
    centerX,
    centerY,
    baseW,
    baseH,
    zoom: safeZoom,
  };
}

/** Same rectangle expressed as percentages of boxW × boxH for CSS positioning. */
export function computeImageBoxPct(boxW, boxH, imgW, imgH, model = {}) {
  const safeBoxW = Math.max(1, Number(boxW) || 1);
  const safeBoxH = Math.max(1, Number(boxH) || 1);
  const rect = computeImageBoxRect(safeBoxW, safeBoxH, imgW, imgH, model);
  return {
    leftPct: (rect.x / safeBoxW) * 100,
    topPct: (rect.y / safeBoxH) * 100,
    widthPct: (rect.w / safeBoxW) * 100,
    heightPct: (rect.h / safeBoxH) * 100,
    centerXPct: (rect.centerX / safeBoxW) * 100,
    centerYPct: (rect.centerY / safeBoxH) * 100,
    zoom: rect.zoom,
  };
}

/** Translates a pointer delta (dxPx, dyPx) inside a box into clamped offsetX/offsetY. */
export function computeDragOffsetPct(origOffsetX, origOffsetY, dxPx, dyPx, boxW, boxH) {
  const safeBoxW = Math.max(1, Number(boxW) || 1);
  const safeBoxH = Math.max(1, Number(boxH) || 1);
  return {
    offsetX: clampOffset((Number(origOffsetX) || 0) + (dxPx / safeBoxW) * 100),
    offsetY: clampOffset((Number(origOffsetY) || 0) + (dyPx / safeBoxH) * 100),
  };
}

/**
 * Computes the new clamped zoom factor while dragging a corner scale handle
 * around the image center (centerX, centerY). Projects onto the original
 * corner radial vector so dragging inward shrinks smoothly and dragging
 * outward enlarges smoothly without sign-flip jumps.
 */
export function computeCornerScaleZoom(origZoom, centerX, centerY, startX, startY, currX, currY) {
  const vx = startX - centerX;
  const vy = startY - centerY;
  const origDistSq = vx * vx + vy * vy;
  if (origDistSq < 1) return clampZoom(origZoom);
  const origDist = Math.sqrt(origDistSq);
  const projDist = ((currX - centerX) * vx + (currY - centerY) * vy) / origDist;
  const ratio = Math.max(0.05, projDist / origDist);
  return clampZoom((Number(origZoom) || 1) * ratio);
}

/**
 * Resolves what pressing Suppr / Delete on the board should do:
 *   - `'remove-layer'` when an overlay compositing layer is selected;
 *   - `'clear-base-media'` when the panel's background media (`Fond`) is
 *     targeted (via `selectedArtworkTarget === 'base'` or `boardMode === 'move'`)
 *     and the panel actually has a `mediaId`;
 *   - `'noop'` in `move` mode / `base` target when the panel has no `mediaId`
 *     (never delete the panel itself when targeting media);
 *   - `'delete-panel'` when a panel frame is selected in `resize` mode;
 *   - `'delete-bubble'` when a bubble is selected.
 */
export function resolveBoardDeleteAction({
  panel = null,
  bubbleId = null,
  layerId = null,
  selectedArtworkTarget = null,
  boardMode = 'resize',
} = {}) {
  if (panel && layerId) {
    const hasLayer =
      !Array.isArray(panel.imageLayers) || panel.imageLayers.some((l) => l.id === layerId);
    if (hasLayer) return 'remove-layer';
  }
  if (panel && (selectedArtworkTarget === 'base' || boardMode === 'move')) {
    return panel.mediaId ? 'clear-base-media' : 'noop';
  }
  if (panel) {
    return 'delete-panel';
  }
  if (bubbleId) {
    return 'delete-bubble';
  }
  return 'noop';
}
