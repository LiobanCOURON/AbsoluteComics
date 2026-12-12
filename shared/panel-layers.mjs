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
