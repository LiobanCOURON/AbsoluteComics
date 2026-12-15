import { getFormatPreset } from '/shared/formats.mjs';
import { computePanelComfyDimensions } from '/shared/comfy-math.mjs';
import { parseChatSlashCommand } from '/shared/chat-commands.mjs';
import {
  MAX_PANEL_LAYERS,
  LAYER_ZOOM_MIN,
  LAYER_ZOOM_MAX,
  computeCornerScaleZoom,
  computeDragOffsetPct,
  computeImageBoxPct,
  computeImageBoxRect,
} from '/shared/panel-layers.mjs';
import {
  applyCornerShapeRect,
  buildPanelShapeSvgPathData,
  buildPanelSvgPathData,
  buildRectShapePathData,
  computeAdjacentPanelsOnResize,
  computeCanonicalGapRealignment,
  computeEdgeGeometry,
  computeObliqueSiblingAdaptation,
  computeOrphanedConversionRestores,
  computePanelShapeOverflow,
  computePanelSnap,
  computeRectShapeSiblingAdaptation,
  findObliqueEdgeIndex,
  findPanelAtPoint,
  fixedGapPctForPage,
  formatCornerRadii,
  formatEdgeModes,
  formatPolygonVertices,
  formatVertexRadii,
  getInclinationDeg,
  hasCornerRadii,
  hasNonDefaultShape,
  parseCornerRadii,
  parseEdgeCurves,
  parseEdgeModes,
  parsePolygonVertices,
  parseVertexRadii,
  resolveCornerShapeRect,
  setEdgeInclinationDeg,
  snapAngleTo45,
  snapVertexAngleTo45,
} from '/shared/panel-geometry.mjs';
import { apiRequest, readFileAsBase64, resolveMediaUrl } from '../api.js';
import { renderPageToCanvas } from '../compositor.js';
import { escapeHtml, openModal, showToast } from '../ui-helpers.js';
import { openAiSettingsModal } from '../modals/ai-settings-modal.js';

let activeContextMenuEl = null;
let activeContextCleanup = null;

function closeContextMenu() {
  if (activeContextCleanup) {
    activeContextCleanup();
    activeContextCleanup = null;
  }
  if (activeContextMenuEl) {
    activeContextMenuEl.remove();
    activeContextMenuEl = null;
  }
}

function openContextMenu(clientX, clientY, title, items) {
  closeContextMenu();
  const menu = document.createElement('div');
  menu.className = 'ac-context-menu';
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', title || 'Menu contextuel');

  if (title) {
    const titleEl = document.createElement('div');
    titleEl.className = 'ac-context-title';
    titleEl.textContent = title;
    menu.appendChild(titleEl);
  }

  for (const item of items) {
    if (item.separator) {
      const sep = document.createElement('div');
      sep.className = 'ac-context-sep';
      menu.appendChild(sep);
      continue;
    }
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `ac-context-item ${item.danger ? 'is-danger' : ''}`;
    btn.setAttribute('role', 'menuitem');
    btn.textContent = item.label;
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      closeContextMenu();
      await item.onSelect?.();
    });
    menu.appendChild(btn);
  }

  document.body.appendChild(menu);
  const rect = menu.getBoundingClientRect();
  const left = Math.max(8, Math.min(window.innerWidth - rect.width - 8, clientX));
  const top = Math.max(8, Math.min(window.innerHeight - rect.height - 8, clientY));
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;

  const onOutside = (e) => {
    if (!menu.contains(e.target)) {
      closeContextMenu();
    }
  };
  const onKey = (e) => {
    if (e.key === 'Escape') {
      closeContextMenu();
    }
  };

  setTimeout(() => {
    window.addEventListener('mousedown', onOutside);
    window.addEventListener('keydown', onKey);
  }, 0);

  activeContextMenuEl = menu;
  activeContextCleanup = () => {
    window.removeEventListener('mousedown', onOutside);
    window.removeEventListener('keydown', onKey);
  };
}

function renderBubbleSvgShape(bubble, bw, bh, txRel, tyRel) {
  if (bubble.type === 'caption') {
    return `<rect x="1.5" y="1.5" width="${Math.max(4, bw - 3)}" height="${Math.max(4, bh - 3)}" fill="#fffdf8" stroke="#18181b" stroke-width="2" />`;
  }

  if (bubble.type === 'thought') {
    const cx = bw / 2;
    const cy = bh / 2;
    const dx = txRel - cx;
    const dy = tyRel - cy;
    const d1x = cx + dx * 0.68;
    const d1y = cy + dy * 0.68;
    const d2x = cx + dx * 0.86;
    const d2y = cy + dy * 0.86;

    const bumps = 10;
    let d = '';
    for (let i = 0; i < bumps; i += 1) {
      const a0 = (i / bumps) * Math.PI * 2;
      const a1 = ((i + 0.5) / bumps) * Math.PI * 2;
      const a2 = ((i + 1) / bumps) * Math.PI * 2;
      const x0 = cx + Math.cos(a0) * (bw * 0.47);
      const y0 = cy + Math.sin(a0) * (bh * 0.47);
      const x1 = cx + Math.cos(a1) * (bw * 0.55);
      const y1 = cy + Math.sin(a1) * (bh * 0.56);
      const x2 = cx + Math.cos(a2) * (bw * 0.47);
      const y2 = cy + Math.sin(a2) * (bh * 0.47);
      if (i === 0) d += `M ${x0.toFixed(1)} ${y0.toFixed(1)} `;
      d += `Q ${x1.toFixed(1)} ${y1.toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)} `;
    }
    d += 'Z';
    return `
      <circle cx="${d1x.toFixed(1)}" cy="${d1y.toFixed(1)}" r="5" fill="#ffffff" stroke="#18181b" stroke-width="2" />
      <circle cx="${d2x.toFixed(1)}" cy="${d2y.toFixed(1)}" r="3.2" fill="#ffffff" stroke="#18181b" stroke-width="1.8" />
      <path d="${d}" fill="#ffffff" stroke="#18181b" stroke-width="2" />
    `;
  }

  if (bubble.type === 'shout') {
    const cx = bw / 2;
    const cy = bh / 2;
    const spikes = 14;
    const pts = [];
    for (let i = 0; i < spikes * 2; i += 1) {
      const a = (i / (spikes * 2)) * Math.PI * 2;
      const rx = i % 2 === 0 ? bw * 0.54 : bw * 0.41;
      const ry = i % 2 === 0 ? bh * 0.56 : bh * 0.41;
      pts.push(`${(cx + Math.cos(a) * rx).toFixed(1)},${(cy + Math.sin(a) * ry).toFixed(1)}`);
    }
    return `<polygon points="${pts.join(' ')}" fill="#ffffff" stroke="#18181b" stroke-width="2.2" stroke-linejoin="round" />`;
  }

  // Standard speech or dashed whisper oval + straight or curved tail
  const cx = bw / 2;
  const cy = bh / 2;
  const angle = Math.atan2(tyRel - cy, txRel - cx);
  const spread = 0.25;
  const b1x = cx + Math.cos(angle - spread) * (bw * 0.4);
  const b1y = cy + Math.sin(angle - spread) * (bh * 0.4);
  const b2x = cx + Math.cos(angle + spread) * (bw * 0.4);
  const b2y = cy + Math.sin(angle + spread) * (bh * 0.4);
  const dashAttr = bubble.type === 'whisper' ? 'stroke-dasharray="5,4"' : '';

  const isCurved = bubble.tailStyle === 'curved';
  const perpX = -(tyRel - cy) * 0.22;
  const perpY = (txRel - cx) * 0.22;
  const c1x = (b1x + txRel) / 2 + perpX;
  const c1y = (b1y + tyRel) / 2 + perpY;
  const c2x = (b2x + txRel) / 2 + perpX * 0.55;
  const c2y = (b2y + tyRel) / 2 + perpY * 0.55;

  const tailD = isCurved
    ? `M ${b1x.toFixed(1)} ${b1y.toFixed(1)} Q ${c1x.toFixed(1)} ${c1y.toFixed(1)} ${txRel.toFixed(1)} ${tyRel.toFixed(1)} Q ${c2x.toFixed(1)} ${c2y.toFixed(1)} ${b2x.toFixed(1)} ${b2y.toFixed(1)} Z`
    : `M ${b1x.toFixed(1)} ${b1y.toFixed(1)} L ${txRel.toFixed(1)} ${tyRel.toFixed(1)} L ${b2x.toFixed(1)} ${b2y.toFixed(1)} Z`;

  return `
    <path d="${tailD}" fill="#ffffff" stroke="#18181b" stroke-width="2.2" stroke-linejoin="round" ${dashAttr} />
    <ellipse cx="${cx}" cy="${cy}" rx="${bw * 0.485}" ry="${bh * 0.485}" fill="#ffffff" stroke="#18181b" stroke-width="2.2" ${dashAttr} />
    <path d="${tailD}" fill="#ffffff" />
    <ellipse cx="${cx}" cy="${cy}" rx="${Math.max(4, bw * 0.47)}" ry="${Math.max(4, bh * 0.47)}" fill="#ffffff" />
  `;
}

function renderBubblePaletteIcons() {
  const items = [
    {
      type: 'speech',
      label: 'Dialogue',
      svg: `<svg viewBox="0 0 80 54" width="66" height="44" aria-hidden="true">
        <path d="M22 40 L16 50 L32 42" fill="#ffffff" stroke="#272420" stroke-width="2" stroke-linejoin="round"/>
        <ellipse cx="40" cy="24" rx="28" ry="18" fill="#ffffff" stroke="#272420" stroke-width="2"/>
        <path d="M23 39 L17 48 L33 41" fill="#ffffff"/>
        <ellipse cx="40" cy="24" rx="26.5" ry="16.5" fill="#ffffff"/>
      </svg>`,
    },
    {
      type: 'thought',
      label: 'Pensée',
      svg: `<svg viewBox="0 0 80 58" width="66" height="48" aria-hidden="true">
        <path d="M24 36 C14 36 10 27 16 20 C14 12 24 7 33 11 C39 5 52 7 55 15 C64 15 69 24 63 32 C66 40 55 44 47 40 C41 44 29 43 24 36 Z" fill="#ffffff" stroke="#272420" stroke-width="2" stroke-linejoin="round"/>
        <circle cx="57" cy="46" r="3.6" fill="#ffffff" stroke="#272420" stroke-width="1.8"/>
        <circle cx="64" cy="52" r="2.2" fill="#ffffff" stroke="#272420" stroke-width="1.6"/>
      </svg>`,
    },
    {
      type: 'shout',
      label: 'Cri / Éclat',
      svg: `<svg viewBox="0 0 80 56" width="66" height="46" aria-hidden="true">
        <polygon points="40,4 47,16 61,8 57,21 72,22 60,31 70,43 54,40 50,52 40,42 29,51 27,39 11,43 21,31 9,22 24,20 20,8 34,16" fill="#ffffff" stroke="#272420" stroke-width="2" stroke-linejoin="round"/>
      </svg>`,
    },
    {
      type: 'whisper',
      label: 'Murmure',
      svg: `<svg viewBox="0 0 80 54" width="66" height="44" aria-hidden="true">
        <path d="M46 40 L54 49 L58 38" fill="#ffffff" stroke="#5c554c" stroke-width="1.8" stroke-dasharray="3.5,3" stroke-linejoin="round"/>
        <ellipse cx="40" cy="24" rx="28" ry="18" fill="#ffffff" stroke="#5c554c" stroke-width="1.8" stroke-dasharray="4,3"/>
        <ellipse cx="40" cy="24" rx="26.5" ry="16.5" fill="#ffffff"/>
      </svg>`,
    },
    {
      type: 'caption',
      label: 'Cartouche',
      svg: `<svg viewBox="0 0 80 46" width="66" height="38" aria-hidden="true">
        <rect x="8" y="9" width="64" height="28" rx="2" fill="#fffdf8" stroke="#272420" stroke-width="2"/>
        <line x1="16" y1="19" x2="64" y2="19" stroke="#7d756b" stroke-width="1.6" stroke-linecap="round"/>
        <line x1="16" y1="27" x2="50" y2="27" stroke="#7d756b" stroke-width="1.6" stroke-linecap="round"/>
      </svg>`,
    },
  ];

  return items
    .map(
      (item) => `
      <button
        type="button"
        class="bubble-palette-btn"
        draggable="true"
        data-bubble-template="${item.type}"
        title="Cliquer ou glisser dans n'importe quelle case : ${item.label}"
      >
        ${item.svg}
        <span class="bubble-palette-label">${item.label}</span>
      </button>
    `
    )
    .join('');
}

// Verrou du chat unifié pendant un échange LLM / tool-calling (y compris
// génération ComfyUI ou rendu de planche) : variable module pour survivre
// aux re-rendus complets du renderer.
let chatBusy = false;
let chatBusyStatus = 'Réflexion en cours…';
let chatPendingUserText = '';
let chatDraftText = '';

async function renderWorkspacePageSnapshot(ws, pageNumber) {
  const page = ws.pages.find((p) => Number(p.pageNumber) === Number(pageNumber));
  if (!page) return null;
  const pPanels = ws.panels.filter((p) => p.pageId === page.id);
  const pBubbles = ws.bubbles.filter((b) => b.pageId === page.id);
  const canvas = await renderPageToCanvas(page, pPanels, pBubbles, ws.project, { scale: 0.45 });
  return canvas.toDataURL('image/jpeg', 0.85);
}

// Cache natural image dimensions keyed by resolved src so DOM artwork boxes
// match Canvas export geometry synchronously across re-renders.
const mediaDimsCache = new Map();
let alphaProbeCanvas = null;
let alphaProbeCtx = null;

function clampArtworkZoom(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 1;
  return Math.round(Math.min(LAYER_ZOOM_MAX, Math.max(LAYER_ZOOM_MIN, n)) * 100) / 100;
}

function getMediaDims(url, imgEl = null) {
  if (imgEl && imgEl.naturalWidth > 0 && imgEl.naturalHeight > 0) {
    const dims = { w: imgEl.naturalWidth, h: imgEl.naturalHeight };
    if (url) mediaDimsCache.set(url, dims);
    const attrSrc = imgEl.getAttribute('src');
    if (attrSrc) mediaDimsCache.set(attrSrc, dims);
    return dims;
  }
  if (!url) return null;
  return mediaDimsCache.get(url) || null;
}

function getPanelSurfaceDims(panel, contentW, contentH) {
  const baseW = Math.max(1, (panel.w / 100) * contentW);
  const baseH = Math.max(1, (panel.h / 100) * contentH);
  const ov = computePanelShapeOverflow(panel, baseW, baseH);
  return {
    ov,
    baseW,
    baseH,
    surfW: baseW * (1 + (ov.left + ov.right) / 100),
    surfH: baseH * (1 + (ov.top + ov.bottom) / 100),
  };
}

function buildClipPathTransform(ov, panelPxW, panelPxH) {
  const hasOverflow = ov.left > 0 || ov.top > 0 || ov.right > 0 || ov.bottom > 0;
  const rangeX = Math.max(1, ov.maxX - ov.minX);
  const rangeY = Math.max(1, ov.maxY - ov.minY);
  const tx = hasOverflow ? ov.left / rangeX : 0;
  const ty = hasOverflow ? ov.top / rangeY : 0;
  const sx = 100 / (Math.max(1, panelPxW) * rangeX);
  const sy = 100 / (Math.max(1, panelPxH) * rangeY);
  return `translate(${tx.toFixed(6)} ${ty.toFixed(6)}) scale(${sx.toFixed(6)} ${sy.toFixed(6)})`;
}

function buildArtworkInlineStyle(url, surfW, surfH, model, extra = '') {
  const dims = url ? mediaDimsCache.get(url) : null;
  if (!dims) {
    return `left:0%;top:0%;width:100%;height:100%;object-fit:${model.fit || 'contain'};${extra}`;
  }
  const pct = computeImageBoxPct(surfW, surfH, dims.w, dims.h, model);
  return `left:${pct.leftPct.toFixed(3)}%;top:${pct.topPct.toFixed(3)}%;width:${pct.widthPct.toFixed(3)}%;height:${pct.heightPct.toFixed(3)}%;object-fit:fill;${extra}`;
}

function applyArtworkBoxToEl(imgEl, url, surfW, surfH, model) {
  if (!imgEl) return null;
  const dims = getMediaDims(url, imgEl);
  if (!dims) return null;
  const pct = computeImageBoxPct(surfW, surfH, dims.w, dims.h, model);
  imgEl.style.left = `${pct.leftPct.toFixed(3)}%`;
  imgEl.style.top = `${pct.topPct.toFixed(3)}%`;
  imgEl.style.width = `${pct.widthPct.toFixed(3)}%`;
  imgEl.style.height = `${pct.heightPct.toFixed(3)}%`;
  imgEl.style.objectFit = 'fill';
  imgEl.style.transform = '';
  return { dims, pct };
}

function resyncSurfaceArtworks(surfaceEl, panel, surfW, surfH) {
  if (!surfaceEl || !panel) return;
  const baseImgEl = surfaceEl.querySelector('.board-panel-media');
  if (baseImgEl && panel.mediaId) {
    const baseUrl = baseImgEl.getAttribute('src') || (panel.mediaPath ? resolveMediaUrl(panel.mediaPath) : '');
    applyArtworkBoxToEl(baseImgEl, baseUrl, surfW, surfH, {
      fit: panel.imageFit === 'contain' ? 'contain' : 'cover',
      zoom: panel.imageZoom ?? 1,
      offsetX: panel.imageOffsetX || 0,
      offsetY: panel.imageOffsetY || 0,
    });
  }
  const layers = Array.isArray(panel.imageLayers) ? panel.imageLayers : [];
  for (const layerEl of surfaceEl.querySelectorAll('.board-panel-layer')) {
    const layer = layers.find((l) => l.id === layerEl.dataset.layerId);
    if (!layer) continue;
    const layerUrl = layerEl.getAttribute('src') || (layer.mediaPath ? resolveMediaUrl(layer.mediaPath) : '');
    applyArtworkBoxToEl(layerEl, layerUrl, surfW, surfH, {
      fit: layer.fit === 'cover' ? 'cover' : 'contain',
      zoom: layer.zoom ?? 1,
      offsetX: layer.offsetX || 0,
      offsetY: layer.offsetY || 0,
    });
  }
}

function computeTransformBoxControls(panel, contentW, contentH, dims, model) {
  const { ov, baseW: panelPxW, baseH: panelPxH, surfW, surfH } = getPanelSurfaceDims(
    panel,
    contentW,
    contentH
  );
  const surfPct = computeImageBoxPct(surfW, surfH, dims.w, dims.h, model);
  const surfScaleX = 1 + (ov.left + ov.right) / 100;
  const surfScaleY = 1 + (ov.top + ov.bottom) / 100;
  const leftPct = -ov.left + surfPct.leftPct * surfScaleX;
  const topPct = -ov.top + surfPct.topPct * surfScaleY;
  const widthPct = surfPct.widthPct * surfScaleX;
  const heightPct = surfPct.heightPct * surfScaleY;

  const imgLeft = (leftPct / 100) * panelPxW;
  const imgTop = (topPct / 100) * panelPxH;
  const imgRight = ((leftPct + widthPct) / 100) * panelPxW;
  const imgBottom = ((topPct + heightPct) / 100) * panelPxH;
  const imgCx = (imgLeft + imgRight) / 2;
  const imgCy = (imgTop + imgBottom) / 2;

  const clampPx = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const pad = Math.min(7, Math.max(3, Math.min(panelPxW, panelPxH) / 6));
  const maxX = Math.max(pad, panelPxW - pad);
  const maxY = Math.max(pad, panelPxH - pad);

  const corners = {
    nw: { rawX: imgLeft, rawY: imgTop, sx: -1, sy: -1 },
    ne: { rawX: imgRight, rawY: imgTop, sx: 1, sy: -1 },
    se: { rawX: imgRight, rawY: imgBottom, sx: 1, sy: 1 },
    sw: { rawX: imgLeft, rawY: imgBottom, sx: -1, sy: 1 },
  };
  const handles = {};
  for (const [key, cfg] of Object.entries(corners)) {
    const x = clampPx(cfg.rawX, pad, maxX);
    const y = clampPx(cfg.rawY, pad, maxY);
    const visible = (x - imgCx) * cfg.sx > 4 && (y - imgCy) * cfg.sy > 4;
    handles[key] = { x, y, visible };
  }

  let lblTop = clampPx(imgTop + 6, 6, Math.max(6, panelPxH - 24));
  let lblLeft = clampPx(imgLeft + 6, 6, Math.max(6, panelPxW - 110));
  if (lblTop < 26 && lblLeft < 32 && panelPxW > 72) {
    lblLeft = clampPx(32, 6, Math.max(6, panelPxW - 110));
  }

  return {
    surfPct,
    handles,
    labelPos: { left: lblLeft, top: lblTop },
    zoom: surfPct.zoom,
  };
}

function syncTransformBoxDom(panelEl, panel, contentW, contentH, imgEl, url, model, labelText) {
  const boxEl = panelEl?.querySelector(`[data-layer-transform-box="${CSS.escape(panel.id)}"]`);
  const ctrlEl = panelEl?.querySelector(`[data-layer-transform-controls="${CSS.escape(panel.id)}"]`);
  if (!boxEl && !ctrlEl) return;
  const dims = getMediaDims(url, imgEl);
  if (!dims) {
    if (boxEl) boxEl.hidden = true;
    if (ctrlEl) ctrlEl.hidden = true;
    return;
  }
  const { surfPct, handles, labelPos, zoom } = computeTransformBoxControls(
    panel,
    contentW,
    contentH,
    dims,
    model
  );
  if (boxEl) {
    boxEl.hidden = false;
    boxEl.style.left = `${surfPct.leftPct.toFixed(3)}%`;
    boxEl.style.top = `${surfPct.topPct.toFixed(3)}%`;
    boxEl.style.width = `${surfPct.widthPct.toFixed(3)}%`;
    boxEl.style.height = `${surfPct.heightPct.toFixed(3)}%`;
  }
  if (ctrlEl) {
    ctrlEl.hidden = false;
    const lbl = ctrlEl.querySelector('.layer-transform-label');
    if (lbl) {
      if (labelText) lbl.textContent = `${labelText} · ${zoom}×`;
      lbl.style.left = `${labelPos.left.toFixed(1)}px`;
      lbl.style.top = `${labelPos.top.toFixed(1)}px`;
    }
    for (const [corner, pos] of Object.entries(handles)) {
      const hEl = ctrlEl.querySelector(`[data-scale-corner="${corner}"]`);
      if (!hEl) continue;
      hEl.hidden = !pos.visible;
      hEl.style.left = `${pos.x.toFixed(1)}px`;
      hEl.style.top = `${pos.y.toFixed(1)}px`;
    }
  }
}

function pickPanelArtworkAtPoint(surfaceEl, clientX, clientY, panel) {
  const layers = Array.isArray(panel.imageLayers) ? panel.imageLayers : [];
  let topContainedLayer = null;

  for (let i = layers.length - 1; i >= 0; i -= 1) {
    const layer = layers[i];
    const imgEl = surfaceEl.querySelector(`[data-layer-id="${CSS.escape(layer.id)}"]`);
    if (!imgEl) continue;
    const rect = imgEl.getBoundingClientRect();
    if (
      clientX < rect.left ||
      clientX > rect.right ||
      clientY < rect.top ||
      clientY > rect.bottom
    ) {
      continue;
    }
    if (!topContainedLayer) {
      topContainedLayer = { type: 'layer', layer, imgEl };
    }
    if (!imgEl.complete || !imgEl.naturalWidth || !imgEl.naturalHeight) {
      return { type: 'layer', layer, imgEl };
    }
    if (!alphaProbeCanvas) {
      alphaProbeCanvas = document.createElement('canvas');
      alphaProbeCanvas.width = 1;
      alphaProbeCanvas.height = 1;
      alphaProbeCtx = alphaProbeCanvas.getContext('2d', { willReadFrequently: true });
    }
    try {
      const sx = Math.max(
        0,
        Math.min(
          imgEl.naturalWidth - 1,
          Math.floor(((clientX - rect.left) / Math.max(1, rect.width)) * imgEl.naturalWidth)
        )
      );
      const sy = Math.max(
        0,
        Math.min(
          imgEl.naturalHeight - 1,
          Math.floor(((clientY - rect.top) / Math.max(1, rect.height)) * imgEl.naturalHeight)
        )
      );
      alphaProbeCtx.clearRect(0, 0, 1, 1);
      alphaProbeCtx.drawImage(imgEl, sx, sy, 1, 1, 0, 0, 1, 1);
      const alpha = alphaProbeCtx.getImageData(0, 0, 1, 1).data[3];
      if (alpha > 8) {
        return { type: 'layer', layer, imgEl };
      }
    } catch {
      return { type: 'layer', layer, imgEl };
    }
  }

  if (panel.mediaId) {
    return { type: 'base', imgEl: surfaceEl.querySelector('.board-panel-media') };
  }
  return topContainedLayer;
}

export function renderBoardView(container, state, actions) {
  closeContextMenu();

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

  const selectedPanel = pagePanels.find((p) => p.id === state.selectedPanelId) || null;
  const selectedBubble = pageBubbles.find((b) => b.id === state.selectedBubbleId) || null;
  const selectedLayerId = state.selectedLayerId || null;
  const selectedArtworkTarget = state.selectedArtworkTarget || null;
  const docks = state.docks || { media: true, bubbles: true, chat: true };
  const mediaTab = state.mediaTab || 'all';
  const rightTab = state.rightTab || 'chat';
  const boardMode = state.boardMode || 'resize';
  const fixedGap = state.fixedGap !== false;

  const zoom = state.boardZoom || 0.3;
  const sheetW = Math.round((activePage?.pageWidth || 1654) * zoom);
  const sheetH = Math.round((activePage?.pageHeight || 2339) * zoom);
  const marginPx = Math.round((activePage?.margin || 48) * zoom);
  const contentW = Math.max(80, sheetW - marginPx * 2);
  const contentH = Math.max(80, sheetH - marginPx * 2);

  const dirText =
    ws.project.readingDirection === 'rtl'
      ? 'Droite → Gauche (Manga)'
      : ws.project.readingDirection === 'ttb'
      ? 'Défilement Webtoon'
      : 'Gauche → Droite';

  const pageTabsHtml = ws.pages
    .map((pg) => {
      const label =
        ws.project.format === 'webtoon'
          ? `Épisode ${String(pg.pageNumber).padStart(2, '0')}`
          : `Planche ${String(pg.pageNumber).padStart(2, '0')}`;
      return `
        <button
          type="button"
          class="page-tab-btn ${activePage?.id === pg.id ? 'is-active' : ''}"
          data-select-page="${escapeHtml(pg.id)}"
          title="${escapeHtml(pg.title)}"
        >
          ${label}
        </button>
      `;
    })
    .join('');

  const filteredMedia =
    mediaTab === 'all' ? ws.mediaAssets : ws.mediaAssets.filter((m) => m.category === mediaTab);

  const mediaCardsHtml =
    filteredMedia.length > 0
      ? filteredMedia
          .map(
            (m) => `
          <div class="media-dock-item">
            <button
              type="button"
              class="media-dock-card"
              draggable="true"
              data-media-card="${escapeHtml(m.id)}"
              title="Cliquer pour poser/superposer dans la case active, glisser vers une case, ou clic droit"
            >
              <div class="media-dock-thumb">
                <img src="${escapeHtml(resolveMediaUrl(m.relativePath))}" alt="${escapeHtml(m.title)}" />
              </div>
              <div class="media-dock-info">
                <span class="media-dock-title">${escapeHtml(m.title)}</span>
                <span class="media-dock-sub">${escapeHtml(m.prompt || m.relativePath)}</span>
              </div>
            </button>
            <button
              type="button"
              class="media-dock-stack-btn"
              data-stack-media="${escapeHtml(m.id)}"
              title="Superposer en nouvelle couche sur la case active"
              aria-label="Superposer ${escapeHtml(m.title)} en couche"
            >+</button>
          </div>
        `
          )
          .join('')
      : `<div class="empty-state-box" style="padding:18px 12px;font-size:12px;">
          <p style="margin:0;">Aucun média dans cet onglet. Cliquez sur + pour importer.</p>
         </div>`;

  const clipDefsHtml = pagePanels
    .map((p) => {
      const panelPxW = Math.max(1, (p.w / 100) * contentW);
      const panelPxH = Math.max(1, (p.h / 100) * contentH);
      const pathPx = buildPanelShapeSvgPathData(p, panelPxW, panelPxH);
      const ov = computePanelShapeOverflow(p, panelPxW, panelPxH);
      const tf = ` transform="${buildClipPathTransform(ov, panelPxW, panelPxH)}"`;
      return `<clipPath id="clip-${escapeHtml(p.id)}" clipPathUnits="objectBoundingBox"><path id="clip-path-${escapeHtml(p.id)}" d="${pathPx}"${tf} /></clipPath>`;
    })
    .join('');

  const panelsDom = pagePanels
    .map((p) => {
      const isSelected = selectedPanel?.id === p.id;
      const imgUrl = p.mediaPath ? resolveMediaUrl(p.mediaPath) : '';
      const nonDefault = hasNonDefaultShape(p);
      const verts = parsePolygonVertices(p.clipPolygon);
      const curves = parseEdgeCurves(p.edgeCurves, verts.length);
      const cornerRadii = parseCornerRadii(p.cornerRadii);
      const { ov: shapeOverflow, baseW: panelPxW, baseH: panelPxH, surfW, surfH } = getPanelSurfaceDims(
        p,
        contentW,
        contentH
      );
      const pathPx = buildPanelShapeSvgPathData(p, panelPxW, panelPxH);
      const borderPx = Math.max(1.8, (p.borderWidth || 2.5) * zoom * 1.45);
      const isBottomRightTriangle =
        p.clipPolygon && !String(p.clipPolygon).trim().startsWith('0 0');

      const classes = [
        'board-panel',
        isSelected ? 'is-selected' : '',
        boardMode === 'move' ? 'is-move-mode' : '',
        ws.project.grayscale ? 'is-grayscale' : '',
        ws.project.screentone ? 'is-screentone' : '',
      ]
        .filter(Boolean)
        .join(' ');

      const baseModel = {
        fit: p.imageFit === 'contain' ? 'contain' : 'cover',
        zoom: p.imageZoom ?? 1,
        offsetX: p.imageOffsetX || 0,
        offsetY: p.imageOffsetY || 0,
      };
      // Outward curves ("excrescences") extend the shape beyond the panel rect:
      // the surface (and thus the image) covers the extended box, clipped to
      // the shape — while overflow:hidden stays active so images never leak out.
      const imgStyle = imgUrl ? buildArtworkInlineStyle(imgUrl, surfW, surfH, baseModel) : '';
      const overflowStyle =
        shapeOverflow.left > 0 || shapeOverflow.top > 0 || shapeOverflow.right > 0 || shapeOverflow.bottom > 0
          ? `left:${-shapeOverflow.left}%;top:${-shapeOverflow.top}%;width:${100 + shapeOverflow.left + shapeOverflow.right}%;height:${100 + shapeOverflow.top + shapeOverflow.bottom}%;right:auto;bottom:auto;`
          : '';
      const surfaceStyle = nonDefault
        ? `${overflowStyle}clip-path:url(#clip-${escapeHtml(p.id)});`
        : `border:${borderPx}px solid #18181b;border-radius:${p.borderRadius || 2}px;`;

      const tagPositionStyle = isBottomRightTriangle
        ? 'top:auto;left:auto;bottom:6px;right:6px;'
        : '';

      const isTopLeftTriangle =
        p.clipPolygon && String(p.clipPolygon).trim().startsWith('0 0');
      const emptyAlignStyle = isTopLeftTriangle
        ? 'align-items:flex-start;justify-content:flex-start;text-align:left;padding:28px 34% 10px 10px;'
        : isBottomRightTriangle
        ? 'align-items:flex-end;justify-content:flex-end;text-align:right;padding:10px 10px 26px 34%;'
        : '';

      const showShapeHandles = boardMode === 'resize' && isSelected;
      const vertexHandlesHtml =
        showShapeHandles && p.clipPolygon
          ? verts
              .map(([vx, vy], idx) => {
                const leftExpr = `${vx}%`;
                const topExpr = `${vy}%`;
                return `<div class="handle-vertex" data-vertex-panel="${escapeHtml(p.id)}" data-vertex-idx="${idx}" style="left:${leftExpr};top:${topExpr};" title="Déplacer le sommet (bords obliques, snap 45°)" aria-label="Sommet oblique ${idx + 1}"></div>`;
              })
              .join('')
          : '';

      const curveHandlesHtml = showShapeHandles
        ? verts
            .map((_, idx) => {
              const p0 = verts[idx];
              const p1 = verts[(idx + 1) % verts.length];
              const g = computeEdgeGeometry(p0, p1, curves[idx], panelPxW / 100, panelPxH / 100);
              const gxPct = (g.hx / panelPxW) * 100;
              const gyPct = (g.hy / panelPxH) * 100;
              const isNearFlat = Math.abs(curves[idx]) < 0.2 && !p.clipPolygon;
              const leftExpr = isNearFlat
                ? `calc(${gxPct.toFixed(2)}% + ${(-g.nx * 9).toFixed(1)}px)`
                : `${gxPct.toFixed(2)}%`;
              const topExpr = isNearFlat
                ? `calc(${gyPct.toFixed(2)}% + ${(-g.ny * 9).toFixed(1)}px)`
                : `${gyPct.toFixed(2)}%`;
              const edgeMode = parseEdgeModes(p.edgeModes, verts.length)[idx];
              return `<div class="handle-curve ${Math.abs(curves[idx]) > 0.2 ? 'is-curved' : ''} ${edgeMode === 'peak' ? 'is-peak' : ''}" data-curve-panel="${escapeHtml(p.id)}" data-curve-idx="${idx}" style="left:${leftExpr};top:${topExpr};" title="Glisser pour déformer ce bord · clic droit : arrondi ↔ droit (pointe)" aria-label="Bord ${idx + 1} : ${edgeMode === 'peak' ? 'droit en pointe' : 'courbe arrondie'}"></div>`;
            })
            .join('')
        : '';

      const cornerHandlesHtml =
        showShapeHandles && !p.clipPolygon
          ? [0, 1, 2, 3]
              .map(
                (idx) =>
                  `<div class="handle-corner handle-corner-${['tl', 'tr', 'br', 'bl'][idx]} ${Math.abs(cornerRadii[idx]) > 0.2 ? 'is-rounded' : ''} ${cornerRadii[idx] < -0.2 ? 'is-forward' : ''}" data-corner-panel="${escapeHtml(p.id)}" data-corner-idx="${idx}" title="Glisser : arrondir vers l'intérieur ou l'extérieur · clic : arrondi / angle droit" aria-label="Arrondi coin ${idx + 1}"></div>`
              )
              .join('')
          : '';

      const anchorLabel =
        p.mediaId && p.mediaAnchor && p.mediaAnchor !== 'free'
          ? `<span class="panel-lock-tag">${p.mediaAnchor === 'center' ? 'Média centré' : 'Média fixé'}</span>`
          : '';

      // Compositing layers ("couches") stacked over the base image. Array
      // order = stacking order (bottom → top). Each layer uses the same
      // computeImageBoxPct rectangle model as Canvas export, and transparent
      // PNGs preserve their alpha channel.
      const panelLayers = Array.isArray(p.imageLayers) ? p.imageLayers : [];
      const layersHtml = panelLayers
        .map((layer, layerIdx) => {
          const layerUrl = layer.mediaPath ? resolveMediaUrl(layer.mediaPath) : '';
          if (!layerUrl) return '';
          const isLayerSelected = selectedLayerId === layer.id;
          const layerStyle = buildArtworkInlineStyle(
            layerUrl,
            surfW,
            surfH,
            {
              fit: layer.fit === 'cover' ? 'cover' : 'contain',
              zoom: layer.zoom ?? 1,
              offsetX: layer.offsetX || 0,
              offsetY: layer.offsetY || 0,
            },
            `z-index:${10 + layerIdx};`
          );
          return `<img class="board-panel-layer ${isLayerSelected ? 'is-selected' : ''}" data-panel-layer="${escapeHtml(p.id)}" data-layer-id="${escapeHtml(layer.id)}" src="${escapeHtml(layerUrl)}" alt="" draggable="false" style="${layerStyle}" />`;
        })
        .join('');

      const activeLayer = isSelected && selectedLayerId
        ? panelLayers.find((l) => l.id === selectedLayerId) || null
        : null;
      const activeTransformTarget =
        boardMode === 'move' && isSelected
          ? activeLayer
            ? {
                layerId: activeLayer.id,
                url: activeLayer.mediaPath ? resolveMediaUrl(activeLayer.mediaPath) : '',
                model: {
                  fit: activeLayer.fit === 'cover' ? 'cover' : 'contain',
                  zoom: activeLayer.zoom ?? 1,
                  offsetX: activeLayer.offsetX || 0,
                  offsetY: activeLayer.offsetY || 0,
                },
                label:
                  activeLayer.mediaTitle ||
                  (activeLayer.mediaPath || '').split('/').pop() ||
                  'Couche',
              }
            : p.mediaId && imgUrl && (!p.mediaAnchor || p.mediaAnchor === 'free')
            ? {
                layerId: '',
                url: imgUrl,
                model: baseModel,
                label: 'Fond',
              }
            : null
          : null;

      let transformBoxHtml = '';
      let transformControlsHtml = '';
      if (activeTransformTarget && activeTransformTarget.url) {
        const tDims = mediaDimsCache.get(activeTransformTarget.url);
        const controls = tDims
          ? computeTransformBoxControls(p, contentW, contentH, tDims, activeTransformTarget.model)
          : null;
        const boxStyle = controls
          ? `left:${controls.surfPct.leftPct.toFixed(3)}%;top:${controls.surfPct.topPct.toFixed(3)}%;width:${controls.surfPct.widthPct.toFixed(3)}%;height:${controls.surfPct.heightPct.toFixed(3)}%;`
          : '';
        const hiddenAttr = controls ? '' : 'hidden';
        const zoomDisplay = clampArtworkZoom(activeTransformTarget.model.zoom);
        transformBoxHtml = `
          <div
            class="layer-transform-box"
            data-layer-transform-box="${escapeHtml(p.id)}"
            data-target-layer="${escapeHtml(activeTransformTarget.layerId)}"
            style="${boxStyle}"
            ${hiddenAttr}
          ></div>
        `;
        const hStyle = (c) =>
          controls
            ? `style="left:${controls.handles[c].x.toFixed(1)}px;top:${controls.handles[c].y.toFixed(1)}px;"${controls.handles[c].visible ? '' : ' hidden'}`
            : 'hidden';
        const lStyle = controls
          ? `style="left:${controls.labelPos.left.toFixed(1)}px;top:${controls.labelPos.top.toFixed(1)}px;"`
          : '';
        transformControlsHtml = `
          <div
            class="layer-transform-controls"
            data-layer-transform-controls="${escapeHtml(p.id)}"
            ${hiddenAttr}
          >
            <span class="layer-transform-label" ${lStyle}>${escapeHtml(activeTransformTarget.label)} · ${zoomDisplay}×</span>
            <div class="layer-scale-handle is-nw" data-scale-corner="nw" data-scale-panel="${escapeHtml(p.id)}" data-scale-layer="${escapeHtml(activeTransformTarget.layerId)}" ${hStyle('nw')} title="Glisser pour réduire ou agrandir" aria-label="Redimensionner image haut gauche"></div>
            <div class="layer-scale-handle is-ne" data-scale-corner="ne" data-scale-panel="${escapeHtml(p.id)}" data-scale-layer="${escapeHtml(activeTransformTarget.layerId)}" ${hStyle('ne')} title="Glisser pour réduire ou agrandir" aria-label="Redimensionner image haut droit"></div>
            <div class="layer-scale-handle is-se" data-scale-corner="se" data-scale-panel="${escapeHtml(p.id)}" data-scale-layer="${escapeHtml(activeTransformTarget.layerId)}" ${hStyle('se')} title="Glisser pour réduire ou agrandir" aria-label="Redimensionner image bas droit"></div>
            <div class="layer-scale-handle is-sw" data-scale-corner="sw" data-scale-panel="${escapeHtml(p.id)}" data-scale-layer="${escapeHtml(activeTransformTarget.layerId)}" ${hStyle('sw')} title="Glisser pour réduire ou agrandir" aria-label="Redimensionner image bas gauche"></div>
          </div>
        `;
      }

      const vbAttr = `viewBox="0 0 ${panelPxW.toFixed(2)} ${panelPxH.toFixed(2)}" preserveAspectRatio="none"`;
      return `
        <div
          class="${classes}"
          data-panel-id="${escapeHtml(p.id)}"
          style="left:${p.x}%;top:${p.y}%;width:${p.w}%;height:${p.h}%;${nonDefault ? 'pointer-events:none;' : ''}${shapeOverflow.left > 0 || shapeOverflow.top > 0 || shapeOverflow.right > 0 || shapeOverflow.bottom > 0 ? 'z-index:5;' : ''}${isSelected ? 'z-index:6;' : ''}"
        >
          <svg class="board-panel-fill-svg" ${vbAttr} aria-hidden="true" ${nonDefault ? '' : 'hidden'}>
            <path data-fill-path="${escapeHtml(p.id)}" d="${pathPx}" fill="#faf8f2" />
          </svg>
          <div
            class="board-panel-surface"
            data-panel-surface="${escapeHtml(p.id)}"
            data-border-px="${borderPx.toFixed(2)}"
            data-border-radius="${Number(p.borderRadius || 2)}"
            style="${surfaceStyle}pointer-events:auto;"
            tabindex="0"
            role="button"
            aria-label="Case ${p.sortOrder}"
          >
            <span
              class="panel-order-tag ${ws.project.readingDirection === 'rtl' && !isBottomRightTriangle ? 'is-rtl' : ''}"
              style="${tagPositionStyle}"
            >${p.sortOrder}</span>
            ${
              imgUrl
                ? `<img class="board-panel-media" data-panel-base-img="${escapeHtml(p.id)}" src="${escapeHtml(imgUrl)}" alt="Case ${p.sortOrder}" style="${imgStyle}" />`
                : panelLayers.length > 0
                ? ''
                : `<div class="board-panel-empty" style="${emptyAlignStyle}">
                    <strong>Case ${p.sortOrder}</strong>
                    <span>${escapeHtml(p.scriptText ? p.scriptText.slice(0, 62) : 'Glisser un média ou clic droit')}</span>
                   </div>`
            }
            ${layersHtml}
            ${anchorLabel}
            ${transformBoxHtml}
          </div>
          <svg class="board-panel-outline-svg" ${vbAttr} aria-hidden="true" ${nonDefault ? '' : 'hidden'}>
            <path data-outline-path="${escapeHtml(p.id)}" d="${pathPx}" fill="none" stroke="#18181b" stroke-width="${borderPx.toFixed(2)}" stroke-linejoin="round" />
          </svg>
          ${
            isSelected
              ? `
                <div class="panel-selection-box">
                  <div class="panel-floating-bar">
                    <button type="button" data-split-panel="vertical" title="Scinder verticalement">Scinder</button>
                    <button type="button" data-split-panel="horizontal" title="Scinder horizontalement">Horiz.</button>
                    <button type="button" data-split-panel="diagonal" title="Scinder en diagonale">Diagonale</button>
                    <button type="button" data-inspect-panel="${escapeHtml(p.id)}" title="Ouvrir l'inspecteur">Inspecter</button>
                    <button type="button" data-quick-delete-panel="${escapeHtml(p.id)}" style="color:var(--danger);" title="Supprimer la case">Supprimer</button>
                  </div>
                  ${
                    boardMode === 'resize'
                      ? `
                        <div class="handle-sq handle-nw" data-resize-panel="${escapeHtml(p.id)}" data-resize-dir="nw" aria-label="Redimensionner haut gauche"></div>
                        <div class="handle-sq handle-n" data-resize-panel="${escapeHtml(p.id)}" data-resize-dir="n" aria-label="Redimensionner haut"></div>
                        <div class="handle-sq handle-ne" data-resize-panel="${escapeHtml(p.id)}" data-resize-dir="ne" aria-label="Redimensionner haut droit"></div>
                        <div class="handle-sq handle-e" data-resize-panel="${escapeHtml(p.id)}" data-resize-dir="e" aria-label="Redimensionner droite"></div>
                        <div class="handle-sq handle-se" data-resize-panel="${escapeHtml(p.id)}" data-resize-dir="se" aria-label="Redimensionner bas droit"></div>
                        <div class="handle-sq handle-s" data-resize-panel="${escapeHtml(p.id)}" data-resize-dir="s" aria-label="Redimensionner bas"></div>
                        <div class="handle-sq handle-sw" data-resize-panel="${escapeHtml(p.id)}" data-resize-dir="sw" aria-label="Redimensionner bas gauche"></div>
                        <div class="handle-sq handle-w" data-resize-panel="${escapeHtml(p.id)}" data-resize-dir="w" aria-label="Redimensionner gauche"></div>
                        ${vertexHandlesHtml}
                        ${curveHandlesHtml}
                        ${cornerHandlesHtml}
                      `
                      : ''
                  }
                </div>
              `
              : ''
          }
          ${transformControlsHtml}
        </div>
      `;
    })
    .join('');

  const bubblesDom = pageBubbles
    .map((b) => {
      const isSelected = selectedBubble?.id === b.id;
      const bw = (b.w / 100) * contentW;
      const bh = (b.h / 100) * contentH;
      const bx = (b.x / 100) * contentW;
      const by = (b.y / 100) * contentH;
      const txRel = (b.tailX / 100) * contentW - bx;
      const tyRel = (b.tailY / 100) * contentH - by;
      const fontSizePx = Math.max(9, Math.round((b.fontSize || 15) * (sheetW / 820)));

      return `
        <div
          class="bubble-node ${isSelected ? 'is-selected' : ''} ${b.positionLocked ? 'is-locked' : ''}"
          data-bubble-id="${escapeHtml(b.id)}"
          style="left:${b.x}%;top:${b.y}%;width:${b.w}%;height:${b.h}%;${b.positionLocked ? 'cursor:default;' : ''}"
          tabindex="0"
          role="button"
          aria-label="Bulle : ${escapeHtml(b.text.slice(0, 32))}"
        >
          <svg class="bubble-svg-layer" viewBox="0 0 ${Math.max(10, bw)} ${Math.max(10, bh)}" preserveAspectRatio="none">
            ${renderBubbleSvgShape(b, Math.max(10, bw), Math.max(10, bh), txRel, tyRel)}
          </svg>
          <div class="bubble-text" style="position:relative;z-index:2;font-size:${fontSizePx}px;text-align:${escapeHtml(b.align || 'center')};">
            ${escapeHtml(b.text)}
          </div>
          ${b.positionLocked ? `<span class="bubble-lock-tag">Fixe</span>` : ''}
          ${isSelected ? `<div class="resize-handle" data-resize-bubble="${escapeHtml(b.id)}" title="Redimensionner la bulle"></div>` : ''}
        </div>
        ${
          isSelected && b.type !== 'caption'
            ? `<div class="tail-handle" data-tail-bubble="${escapeHtml(b.id)}" style="left:${b.tailX}%;top:${b.tailY}%;" title="Orienter le pointeur de bulle"></div>`
            : ''
        }
      `;
    })
    .join('');

  const restoreButtons = [
    !docks.media ? `<button type="button" class="btn btn-sm" data-open-dock="media">+ Media</button>` : '',
    !docks.bubbles ? `<button type="button" class="btn btn-sm" data-open-dock="bubbles">+ Bulles</button>` : '',
    !docks.chat ? `<button type="button" class="btn btn-sm" data-open-dock="chat">+ Chat</button>` : '',
  ]
    .filter(Boolean)
    .join('');

  container.innerHTML = `
    <div class="board-page-bar">
      <button type="button" class="brand-lockup board-brand" data-go-home title="Retour au menu principal" aria-label="Retour au menu principal">
        <svg class="brand-icon" viewBox="0 0 28 28" width="24" height="24" fill="none" aria-hidden="true">
          <rect x="4" y="3" width="16" height="22" rx="2" fill="#fcf9f2" stroke="#272420" stroke-width="1.8" />
          <path d="M8 9h8M8 13h6" stroke="#78716c" stroke-width="1.5" stroke-linecap="round" />
          <path d="M23 7l-9 9-1.5 4.5 4.5-1.5 9-9-3-3z" fill="#fcf9f2" stroke="#272420" stroke-width="1.6" stroke-linejoin="round" />
        </svg>
        <span class="brand-wordmark">AbsoluteComics</span>
      </button>

      <div class="page-tabs-row" role="tablist" aria-label="Planches du projet">
        <span class="board-row-label">Planches</span>
        ${pageTabsHtml}
        <button type="button" class="page-tab-add" id="btn-board-add-page" title="Ajouter une planche" aria-label="Ajouter une planche">+</button>
      </div>

      <label class="toolbar-checkbox" title="Les cases adjacentes s'adaptent automatiquement au redimensionnement">
        <input type="checkbox" id="chk-fixed-gap" ${fixedGap ? 'checked' : ''} />
        Ecart inter-case fixé
      </label>

      <div class="board-tools-row">
        <div class="segmented" role="group" aria-label="Mode d'édition de la planche">
          <button type="button" class="${boardMode === 'resize' ? 'is-active' : ''}" data-board-mode="resize" title="Redimensionner les cases, bords obliques et courbures">Redimensionner</button>
          <button type="button" class="${boardMode === 'move' ? 'is-active' : ''}" data-board-mode="move" title="Déplacer les médias à l'intérieur des cases">Déplacer</button>
        </div>
        <button type="button" class="btn btn-sm" id="btn-board-undo" title="Annuler (Ctrl+Z)" aria-label="Annuler (Ctrl+Z)" ${actions.canUndo?.() ? '' : 'disabled'}>↶ Annuler</button>
        <button type="button" class="btn btn-sm" id="btn-board-redo" title="Rétablir (Ctrl+Y)" aria-label="Rétablir (Ctrl+Y)" ${actions.canRedo?.() ? '' : 'disabled'}>↷ Rétablir</button>
        <button type="button" class="btn btn-sm" id="btn-add-panel">+ Case</button>
        <select id="board-zoom-select" class="select tabular" style="width:auto;" aria-label="Zoom de la planche">
          <option value="0.3" ${zoom === 0.3 ? 'selected' : ''}>30%</option>
          <option value="0.42" ${zoom === 0.42 ? 'selected' : ''}>42%</option>
          <option value="0.55" ${zoom === 0.55 ? 'selected' : ''}>55%</option>
          <option value="0.72" ${zoom === 0.72 ? 'selected' : ''}>72%</option>
        </select>
        ${restoreButtons}
      </div>
    </div>

    <div class="studio-4col">
      ${
        docks.media
          ? `
            <aside class="dock-panel dock-media" aria-label="Médiathèque rapide">
              <div class="dock-header">
                <h2 class="dock-title">MEDIA</h2>
                <div style="display:flex;align-items:center;gap:4px;">
                  <label class="icon-btn" for="dock-media-upload" title="Importer un média" aria-label="Importer un média">+</label>
                  <input id="dock-media-upload" type="file" accept="image/png,image/jpeg,image/webp" hidden />
                  <button type="button" class="icon-btn" data-close-dock="media" aria-label="Fermer le panneau Média">×</button>
                </div>
              </div>
              <div class="dock-subtabs" role="tablist" aria-label="Catégories de médias">
                <button type="button" class="dock-subtab ${mediaTab === 'all' ? 'is-active' : ''}" data-media-tab="all">Tout</button>
                <button type="button" class="dock-subtab ${mediaTab === 'character' ? 'is-active' : ''}" data-media-tab="character">Personnages</button>
                <button type="button" class="dock-subtab ${mediaTab === 'background' ? 'is-active' : ''}" data-media-tab="background">Décors</button>
                <button type="button" class="dock-subtab ${mediaTab === 'prop' ? 'is-active' : ''}" data-media-tab="prop">Props</button>
                <button type="button" class="dock-subtab ${mediaTab === 'style' ? 'is-active' : ''}" data-media-tab="style">Styles</button>
              </div>
              <div class="dock-scroll">
                ${mediaCardsHtml}
              </div>
            </aside>
          `
          : ''
      }

      <section class="drafting-desk" id="drafting-desk" aria-label="Planche de travail">
        ${
          activePage
            ? `
              <div class="desk-caption">
                <strong>${escapeHtml(activePage.title)}</strong>
                <span class="meta-sep" aria-hidden="true">·</span>
                <span class="tabular">${activePage.pageWidth}×${activePage.pageHeight}</span>
                <span class="meta-sep" aria-hidden="true">·</span>
                <span>${escapeHtml(preset.shortLabel)} (${escapeHtml(dirText)})</span>
                <span class="meta-sep" aria-hidden="true">·</span>
                <span>Mode : <strong>${boardMode === 'move' ? 'Déplacer média' : 'Redimensionner & Courber'}</strong></span>
              </div>

              <div
                class="bristol-sheet"
                id="bristol-sheet"
                data-testid="bristol-sheet"
                style="width:${sheetW}px;height:${sheetH}px;"
              >
                <div class="bristol-margin-guide" style="left:${marginPx}px;top:${marginPx}px;width:${contentW}px;height:${contentH}px;"></div>
                <div class="bristol-content-frame" id="bristol-content-frame" style="left:${marginPx}px;top:${marginPx}px;width:${contentW}px;height:${contentH}px;">
                  <svg id="board-clip-defs" width="0" height="0" style="position:absolute;width:0;height:0;overflow:hidden;pointer-events:none;" aria-hidden="true">
                    <defs>${clipDefsHtml}</defs>
                  </svg>
                  ${panelsDom}
                  <div class="bubble-layer">${bubblesDom}</div>
                </div>
              </div>
            `
            : `<div class="empty-state-box"><p>Aucune planche sélectionnée.</p></div>`
        }
      </section>

      ${
        docks.bubbles
          ? `
            <aside class="dock-panel dock-bubbles" aria-label="Palette de bulles">
              <div class="dock-header">
                <h2 class="dock-title">BULLES</h2>
                <button type="button" class="icon-btn" data-close-dock="bubbles" aria-label="Fermer le panneau Bulles">×</button>
              </div>
              <div class="dock-scroll">
                ${renderBubblePaletteIcons()}
              </div>
            </aside>
          `
          : ''
      }

      ${
        docks.chat
          ? `
            <aside class="dock-panel dock-chat" aria-label="Chat IA et Inspecteur">
              <div class="dock-header">
                <div class="segmented" role="tablist" aria-label="Panneau droit">
                  <button type="button" class="${rightTab === 'chat' ? 'is-active' : ''}" data-right-tab="chat">Chat IA</button>
                  <button type="button" class="${rightTab === 'inspector' ? 'is-active' : ''}" data-right-tab="inspector">Inspecteur</button>
                </div>
                <button type="button" class="icon-btn" data-close-dock="chat" aria-label="Fermer le panneau droit">×</button>
              </div>
              ${
                rightTab === 'chat'
                  ? renderChatDockHtml(ws, pagePanels, selectedPanel, state, activePage)
                  : `<div class="dock-scroll">${renderInspectorHtml(ws, activePage, selectedPanel, selectedBubble, pagePanels, selectedLayerId, boardMode, selectedArtworkTarget)}</div>`
              }
            </aside>
          `
          : ''
      }
    </div>
  `;

  bindBoardEvents(
    container,
    state,
    ws,
    activePage,
    pagePanels,
    pageBubbles,
    selectedPanel,
    selectedBubble,
    contentW,
    contentH,
    actions
  );
}

function renderChatDockHtml(ws, pagePanels, selectedPanel, state, activePage = null) {
  const targetPanel = selectedPanel || pagePanels[0] || null;
  const activePageNumber = activePage?.pageNumber || ws.pages[0]?.pageNumber || 1;
  const messages = ws.chatMessages || [];
  const contextMedia = state.chatContextMediaId
    ? ws.mediaAssets.find((m) => m.id === state.chatContextMediaId) || null
    : null;

  const feedHtml =
    messages.length > 0
      ? messages
          .map((msg) => {
            if (msg.role === 'user') {
              return `<div class="chat-msg-user">${escapeHtml(msg.text)}</div>`;
            }
            const varsHtml =
              Array.isArray(msg.variations) && msg.variations.length > 0
                ? `<div class="chat-variations-stack">
                    ${msg.variations
                      .map(
                        (v, i) => `
                        <button
                          type="button"
                          class="chat-var-btn"
                          data-apply-var-media="${escapeHtml(v.mediaId || '')}"
                          data-apply-var-panel="${escapeHtml(msg.panelId || '')}"
                          title="Appliquer cette variation à la case active"
                        >
                          <img src="${escapeHtml(resolveMediaUrl(v.relativePath))}" alt="${escapeHtml(v.label || `Variation ${i + 1}`)}" />
                          <div class="chat-var-caption">${escapeHtml(v.label || `Variation ${i + 1}`)} · Cliquer pour poser</div>
                        </button>
                      `
                      )
                      .join('')}
                   </div>`
                : '';

            return `
              <div class="chat-msg-assistant">
                <div>${escapeHtml(msg.text)}</div>
                ${varsHtml}
              </div>
            `;
          })
          .join('')
      : `<div class="chat-msg-assistant">
          <div>Assistant de co-création : discutez de vos planches, demandez-lui d'inspecter une page, d'affiner un prompt ou de générer l'illustration d'une case.</div>
         </div>`;

  const lastMsg = messages[messages.length - 1];
  const showPendingUserBubble =
    chatBusy &&
    chatPendingUserText &&
    !(lastMsg && lastMsg.role === 'user' && lastMsg.text === chatPendingUserText);
  const pendingUserHtml = showPendingUserBubble
    ? `<div class="chat-msg-user">${escapeHtml(chatPendingUserText)}</div>`
    : '';

  // Pendant une requête LLM / génération : bulle d'attente en fin de fil + compositeur verrouillé.
  const pendingHtml = chatBusy
    ? `<div class="chat-msg-assistant chat-msg-pending" data-testid="chat-generation-pending">
        <div class="chat-pending-line">
          <span class="chat-pending-spinner" aria-hidden="true"></span>
          <span id="chat-pending-status">${escapeHtml(chatBusyStatus)}</span>
        </div>
       </div>`
    : '';
  const busyAttr = chatBusy ? 'disabled' : '';
  const textareaValue = chatBusy ? '' : chatDraftText;

  return `
    <div class="chat-subheader">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
        <rect x="4" y="6" width="16" height="13" rx="3" />
        <path d="M9 11h.01M15 11h.01M9 15c1.5 1 4.5 1 6 0M12 2v4" stroke-linecap="round" />
      </svg>
      <span style="flex:1;">Chat de Co-Création IA</span>
      ${
        messages.length > 0
          ? `<button type="button" class="btn btn-ghost btn-sm" id="btn-chat-clear" style="padding:2px 6px;min-height:24px;font-size:11px;" ${busyAttr}>Effacer</button>`
          : ''
      }
    </div>

    <div class="chat-feed" id="chat-feed">
      ${feedHtml}
      ${pendingUserHtml}
      ${pendingHtml}
    </div>

    <div class="chat-composer ${chatBusy ? 'is-busy' : ''}" aria-busy="${chatBusy ? 'true' : 'false'}">
      ${
        contextMedia
          ? `
            <div class="chat-context-chip" data-testid="chat-context-chip">
              <img src="${escapeHtml(resolveMediaUrl(contextMedia.relativePath))}" alt="${escapeHtml(contextMedia.title)}" />
              <div style="flex:1;min-width:0;">
                <div style="font-weight:700;">Image source : ${escapeHtml(contextMedia.title)}</div>
                <label style="display:inline-flex;align-items:center;gap:5px;font-size:11px;color:var(--ink-secondary);cursor:pointer;margin-top:2px;">
                  <input type="checkbox" id="chk-chat-i2i" ${state.chatPreferI2i ? 'checked' : ''} ${busyAttr} />
                  <span>Lancer dans le workflow I2I (img2img)</span>
                </label>
              </div>
              <button type="button" class="icon-btn" id="btn-chat-clear-context" aria-label="Retirer l'image du contexte système" ${busyAttr}>×</button>
            </div>
          `
          : ''
      }
      <div class="chat-target-note">
        <span>Cible : <strong>${targetPanel ? `Case ${targetPanel.sortOrder}` : 'Planche'}</strong> · Planche ${activePageNumber}</span>
        <button type="button" class="btn btn-ghost btn-sm" id="btn-chat-open-settings" style="padding:0 4px;min-height:20px;font-size:11px;">Configurer IA</button>
      </div>
      <textarea
        id="chat-prompt-input"
        class="textarea"
        rows="2"
        placeholder="Message IA, ou /generate … / /edit … (direct Qwen 2.1)"
        aria-label="Message pour l'assistant IA"
        ${busyAttr}
      >${escapeHtml(textareaValue)}</textarea>
      <button type="button" class="btn btn-primary btn-sm" id="btn-chat-send" style="width:100%;" ${busyAttr}>${chatBusy ? 'Envoi en cours…' : 'Envoyer'}</button>
    </div>
  `;
}

function clearSnapGuides(frameEl) {
  if (!frameEl) return;
  frameEl.querySelectorAll('.board-snap-guide').forEach((g) => g.remove());
}

function renderSnapGuides(frameEl, guides) {
  if (!frameEl) return;
  clearSnapGuides(frameEl);
  if (guides?.x !== null && guides?.x !== undefined) {
    const v = document.createElement('div');
    v.className = 'board-snap-guide board-snap-guide-v';
    v.dataset.testid = 'snap-guide-v';
    v.style.left = `${guides.x}%`;
    frameEl.appendChild(v);
  }
  if (guides?.y !== null && guides?.y !== undefined) {
    const h = document.createElement('div');
    h.className = 'board-snap-guide board-snap-guide-h';
    h.dataset.testid = 'snap-guide-h';
    h.style.top = `${guides.y}%`;
    frameEl.appendChild(h);
  }
}

/** Collision-safe layer id (Date alone can repeat within the same millisecond). */
function makeLayerId(index = 0) {
  return `lyr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}_${index}`;
}

/**
 * Inspector section for the panel's compositing layers: add from library or
 * by importing a file (transparent PNG kept intact), then per-layer scale
 * (reduce AND enlarge), fit, stacking order and removal. The selected layer
 * can also be dragged directly on the board in Déplacer mode.
 */
function renderLayerInspectorHtml(selectedPanel, ws, selectedLayerId, boardMode, selectedArtworkTarget = null) {
  const layers = Array.isArray(selectedPanel.imageLayers) ? selectedPanel.imageLayers : [];
  const selectedLayer = layers.find((l) => l.id === selectedLayerId) || null;
  const assetOptions = ws.mediaAssets
    .map(
      (m) =>
        `<option value="${escapeHtml(m.id)}">${escapeHtml(m.title || m.relativePath.split('/').pop())}</option>`
    )
    .join('');

  const baseAsset = selectedPanel.mediaId
    ? ws.mediaAssets.find((m) => m.id === selectedPanel.mediaId) || null
    : null;
  const isBaseSelected = !selectedLayerId && (selectedArtworkTarget === 'base' || boardMode === 'move');
  const baseRowHtml = selectedPanel.mediaId
    ? `<div class="layer-row is-base-row ${isBaseSelected ? 'is-selected' : ''}" data-select-base-artwork role="button" tabindex="0" title="Cliquer pour sélectionner l'image de fond">
        <span class="layer-row-order">F</span>
        <span class="layer-row-title">Fond · ${escapeHtml(baseAsset?.title || (selectedPanel.mediaPath || '').split('/').pop() || 'Image')}</span>
        <span class="layer-row-zoom tabular">${selectedPanel.imageZoom ?? 1}×</span>
      </div>`
    : '';

  const rowsHtml = layers
    .map((layer, idx) => {
      const title = layer.mediaTitle || (layer.mediaPath || '').split('/').pop() || layer.mediaId;
      const isSel = selectedLayerId === layer.id;
      return `<div class="layer-row ${isSel ? 'is-selected' : ''}" data-layer-row="${escapeHtml(layer.id)}" role="button" tabindex="0" title="Cliquer pour régler cette couche">
        <span class="layer-row-order tabular">${idx + 1}</span>
        <span class="layer-row-title">${escapeHtml(title)}</span>
        <span class="layer-row-zoom tabular">${layer.zoom ?? 1}×</span>
      </div>`;
    })
    .join('');

  const layerZoom = selectedLayer ? Number(selectedLayer.zoom ?? 1) : 1;
  const editorHtml = selectedLayer
    ? `
      <div class="layer-editor">
        <div class="field">
          <label for="pnl-layer-zoom">Échelle couche (<span id="pnl-layer-zoom-value" class="tabular">${layerZoom}×</span>)</label>
          <div class="zoom-control-row">
            <input id="pnl-layer-zoom" type="range" min="${LAYER_ZOOM_MIN}" max="${LAYER_ZOOM_MAX}" step="0.05" value="${layerZoom}" />
            <input id="pnl-layer-zoom-num" class="input tabular zoom-num-input" type="number" min="${LAYER_ZOOM_MIN}" max="${LAYER_ZOOM_MAX}" step="0.05" value="${layerZoom}" aria-label="Échelle numérique de la couche" />
          </div>
          <div class="zoom-step-row">
            <button type="button" class="btn btn-sm zoom-step-btn" data-layer-zoom-step="-0.15" title="Réduire la couche">−</button>
            <button type="button" class="btn btn-sm zoom-step-btn" data-layer-zoom-reset title="Réinitialiser à 1×">1×</button>
            <button type="button" class="btn btn-sm zoom-step-btn" data-layer-zoom-step="0.15" title="Agrandir la couche">+</button>
            <button type="button" class="btn btn-sm zoom-step-btn" id="btn-layer-recenter" style="margin-left:auto;" title="Recentrer la couche dans la case">Centrer</button>
          </div>
        </div>
        <div class="field">
          <label for="pnl-layer-fit">Ajustement</label>
          <select id="pnl-layer-fit" class="select">
            <option value="contain" ${selectedLayer.fit !== 'cover' ? 'selected' : ''}>Entier (Contain)</option>
            <option value="cover" ${selectedLayer.fit === 'cover' ? 'selected' : ''}>Remplir (Cover)</option>
          </select>
        </div>
        <div class="layer-editor-actions">
          <button type="button" class="btn btn-sm" data-layer-move="up" ${layers.length < 2 ? 'disabled' : ''} title="Passer au-dessus">Monter</button>
          <button type="button" class="btn btn-sm" data-layer-move="down" ${layers.length < 2 ? 'disabled' : ''} title="Passer en dessous">Descendre</button>
          <button type="button" class="btn btn-danger btn-sm" data-layer-delete style="margin-left:auto;">Retirer</button>
        </div>
        <div class="meta-line">En mode Déplacer : glisser la couche, tirer ses coins pour réduire/agrandir ou molette. PNG transparent pris en charge.</div>
      </div>`
    : '';

  return `
    <div class="inspector-group">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
        <h4 style="margin:0;font-size:13px;">Composition & couches (${layers.length})</h4>
        ${
          boardMode !== 'move'
            ? `<button type="button" class="btn btn-sm" id="btn-switch-move-mode" style="padding:2px 8px;min-height:24px;font-size:11px;" title="Activer le mode Déplacer sur la planche">Mode Déplacer</button>`
            : ''
        }
      </div>
      ${
        layers.length === 0
          ? '<div class="meta-line">Composez plusieurs images par case (PNG transparent, personnage, décor, objet…).</div>'
          : ''
      }
      <div class="field">
        <label for="pnl-layer-select">Ajouter depuis la bibliothèque</label>
        <select id="pnl-layer-select" class="select">
          <option value="">Choisir un média…</option>
          ${assetOptions}
        </select>
      </div>
      <div style="display:flex;gap:8px;align-items:center;">
        <button type="button" class="btn btn-sm" id="btn-layer-add" style="flex:1;">Superposer dans la case</button>
        <label class="btn btn-sm" for="pnl-layer-upload" style="margin:0;" title="Importer une image et la poser en couche">Importer</label>
        <input id="pnl-layer-upload" type="file" accept="image/png,image/jpeg,image/webp" hidden />
      </div>
      ${editorHtml}
      ${rowsHtml}
      ${baseRowHtml}
    </div>
  `;
}

function renderInspectorHtml(ws, activePage, selectedPanel, selectedBubble, pagePanels, selectedLayerId = null, boardMode = 'resize', selectedArtworkTarget = null) {
  if (selectedPanel) {
    const comfyDims = computePanelComfyDimensions(selectedPanel, activePage, 1024);
    const panelVerts = parsePolygonVertices(selectedPanel.clipPolygon);
    const obliqueIdx = selectedPanel.clipPolygon ? findObliqueEdgeIndex(panelVerts) : -1;
    const inclinationDeg =
      obliqueIdx >= 0 ? Math.round(getInclinationDeg(panelVerts, obliqueIdx)) : 0;
    const assetOptions = ws.mediaAssets
      .map(
        (m) =>
          `<option value="${escapeHtml(m.id)}" ${selectedPanel.mediaId === m.id ? 'selected' : ''}>${escapeHtml(m.title)} (${escapeHtml(m.relativePath.split('/').pop())})</option>`
      )
      .join('');

    return `
      <div class="inspector-group">
        <div style="display:flex;align-items:center;justify-content:space-between;">
          <h3 class="inspector-title">Case ${selectedPanel.sortOrder}</h3>
          <button type="button" class="btn btn-ghost btn-sm" id="btn-clear-selection">Planche</button>
        </div>
        <div class="meta-line tabular">
          Ratio ComfyUI cible : ${comfyDims.width} × ${comfyDims.height} px (${comfyDims.orientation})
        </div>
        <div class="grid-4">
          <div class="field"><label for="pnl-x">X%</label><input id="pnl-x" class="input tabular" type="number" step="0.5" value="${selectedPanel.x}" data-pnl-num="x" /></div>
          <div class="field"><label for="pnl-y">Y%</label><input id="pnl-y" class="input tabular" type="number" step="0.5" value="${selectedPanel.y}" data-pnl-num="y" /></div>
          <div class="field"><label for="pnl-w">L%</label><input id="pnl-w" class="input tabular" type="number" step="0.5" min="5" max="100" value="${selectedPanel.w}" data-pnl-num="w" /></div>
          <div class="field"><label for="pnl-h">H%</label><input id="pnl-h" class="input tabular" type="number" step="0.5" min="5" max="100" value="${selectedPanel.h}" data-pnl-num="h" /></div>
        </div>
        ${
          hasNonDefaultShape(selectedPanel)
            ? `<button type="button" class="btn btn-sm" id="btn-reset-polygon">Rétablir rectangle droit</button>`
            : ''
        }
        ${
          obliqueIdx >= 0
            ? `
              <div class="field" style="margin-top:10px;">
                <label for="pnl-inclination">Inclinaison oblique (<span id="pnl-inclination-value" class="tabular">${inclinationDeg}°</span>)</label>
                <input id="pnl-inclination" type="range" min="0" max="90" step="1" value="${inclinationDeg}" />
                <div class="meta-line">Repère auto 0° / 45° / 90° : les sommets s'aimantent en glissant.</div>
              </div>
            `
            : ''
        }
      </div>

      <div class="inspector-group">
        <h4 style="margin:0;font-size:13px;">Illustration et IA</h4>
        <div class="field">
          <label for="pnl-script">Description de scène</label>
          <textarea id="pnl-script" class="textarea" rows="2">${escapeHtml(selectedPanel.scriptText)}</textarea>
        </div>
        <div class="field">
          <label for="pnl-prompt">Prompt visuel ComfyUI</label>
          <textarea id="pnl-prompt" class="textarea" rows="3" placeholder="Ex. Franco-Belgian comic panel of…">${escapeHtml(selectedPanel.imagePrompt)}</textarea>
        </div>
        <div class="field">
          <label for="pnl-workflow">Workflow ComfyUI</label>
          <select id="pnl-workflow" class="select">
            <option value="">Défaut des réglages</option>
          </select>
        </div>
        <div id="pnl-refs-box" hidden>
          <label style="display:flex;align-items:center;gap:6px;font-size:12px;cursor:pointer;">
            <input type="checkbox" id="pnl-img2img" ${selectedPanel.mediaId ? '' : 'disabled'} />
            <span id="pnl-ref1-label">Référence 1 : image actuelle de la case</span>
          </label>
          <div class="field" id="pnl-ref2-box" hidden>
            <label for="pnl-ref2">Référence 2 (bibliothèque)</label>
            <select id="pnl-ref2" class="select"></select>
          </div>
          <div class="field" id="pnl-ref3-box" hidden>
            <label for="pnl-ref3">Référence 3 (bibliothèque)</label>
            <select id="pnl-ref3" class="select"></select>
          </div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button type="button" class="btn btn-sm" id="btn-pnl-llm-prompt">Prompt LLM</button>
          <button type="button" class="btn btn-primary btn-sm" id="btn-pnl-comfy-gen">Générer via ComfyUI</button>
        </div>
        <div id="pnl-ai-status" class="status-banner" hidden></div>
      </div>

      <div class="inspector-group">
        <h4 style="margin:0;font-size:13px;">Image de fond et position</h4>
        <div class="field">
          <label for="pnl-media-select">Depuis la bibliothèque</label>
          <select id="pnl-media-select" class="select">
            <option value="">Aucune image</option>
            ${assetOptions}
          </select>
        </div>
        <div class="field">
          <label for="pnl-anchor">Position du média</label>
          <select id="pnl-anchor" class="select">
            <option value="free" ${selectedPanel.mediaAnchor === 'free' ? 'selected' : ''}>Libre (déplaçable en mode Déplacer)</option>
            <option value="center" ${selectedPanel.mediaAnchor === 'center' ? 'selected' : ''}>Fixée au centre du décor</option>
            <option value="locked" ${selectedPanel.mediaAnchor === 'locked' ? 'selected' : ''}>Fixée à la position relative actuelle</option>
          </select>
        </div>
        <div style="display:flex;gap:8px;align-items:center;">
          <label class="btn btn-sm" for="pnl-upload-file" style="margin:0;flex:1;">Importer comme fond</label>
          <input id="pnl-upload-file" type="file" accept="image/png,image/jpeg,image/webp" hidden />
          ${
            selectedPanel.mediaId
              ? `<button type="button" class="btn btn-sm" id="btn-pnl-clear-media" title="Retirer l'image de fond de cette case sans la supprimer de la bibliothèque">Retirer le fond</button>`
              : ''
          }
        </div>
        <div class="field">
          <label for="pnl-fit">Ajustement</label>
          <select id="pnl-fit" class="select">
            <option value="cover" ${selectedPanel.imageFit === 'cover' ? 'selected' : ''}>Remplir (Cover)</option>
            <option value="contain" ${selectedPanel.imageFit === 'contain' ? 'selected' : ''}>Entier (Contain)</option>
          </select>
        </div>
        <div class="field">
          <label for="pnl-zoom">Échelle (<span id="pnl-zoom-value" class="tabular">${selectedPanel.imageZoom}×</span>)</label>
          <div class="zoom-control-row">
            <input id="pnl-zoom" type="range" min="${LAYER_ZOOM_MIN}" max="${LAYER_ZOOM_MAX}" step="0.05" value="${selectedPanel.imageZoom}" />
            <input id="pnl-zoom-num" class="input tabular zoom-num-input" type="number" min="${LAYER_ZOOM_MIN}" max="${LAYER_ZOOM_MAX}" step="0.05" value="${selectedPanel.imageZoom}" aria-label="Échelle numérique du fond" />
          </div>
          <div class="zoom-step-row">
            <button type="button" class="btn btn-sm zoom-step-btn" data-base-zoom-step="-0.15" title="Réduire">−</button>
            <button type="button" class="btn btn-sm zoom-step-btn" data-base-zoom-reset title="Réinitialiser à 1×">1×</button>
            <button type="button" class="btn btn-sm zoom-step-btn" data-base-zoom-step="0.15" title="Agrandir">+</button>
            <button type="button" class="btn btn-sm zoom-step-btn" id="btn-pnl-recenter" style="margin-left:auto;" title="Recentrer l'image dans la case">Centrer</button>
          </div>
        </div>
      </div>

      ${renderLayerInspectorHtml(selectedPanel, ws, selectedLayerId, boardMode, selectedArtworkTarget)}

      <div class="inspector-group">
        <button type="button" class="btn btn-danger btn-sm" id="btn-delete-panel">Supprimer cette case</button>
      </div>
    `;
  }

  if (selectedBubble) {
    const assignedPanel = pagePanels.find((p) => p.id === selectedBubble.panelId);
    return `
      <div class="inspector-group">
        <div style="display:flex;align-items:center;justify-content:space-between;">
          <h3 class="inspector-title">Bulle / Cartouche</h3>
          <button type="button" class="btn btn-ghost btn-sm" id="btn-clear-selection">Planche</button>
        </div>
        <div class="meta-line">
          Case assignée : <strong>${assignedPanel ? `Case ${assignedPanel.sortOrder}` : 'Planche libre'}</strong>
        </div>

        <div class="grid-2">
          <div class="field">
            <label for="bbl-type">Style</label>
            <select id="bbl-type" class="select">
              <option value="speech" ${selectedBubble.type === 'speech' ? 'selected' : ''}>Dialogue</option>
              <option value="thought" ${selectedBubble.type === 'thought' ? 'selected' : ''}>Pensée</option>
              <option value="shout" ${selectedBubble.type === 'shout' ? 'selected' : ''}>Cri / Éclat</option>
              <option value="whisper" ${selectedBubble.type === 'whisper' ? 'selected' : ''}>Murmure</option>
              <option value="caption" ${selectedBubble.type === 'caption' ? 'selected' : ''}>Cartouche</option>
            </select>
          </div>
          <div class="field">
            <label for="bbl-tail-style">Pointeur</label>
            <select id="bbl-tail-style" class="select">
              <option value="straight" ${selectedBubble.tailStyle !== 'curved' ? 'selected' : ''}>Fixe (droit)</option>
              <option value="curved" ${selectedBubble.tailStyle === 'curved' ? 'selected' : ''}>Courbe</option>
            </select>
          </div>
        </div>

        <div class="field">
          <label for="bbl-speaker">Locuteur</label>
          <input id="bbl-speaker" class="input" type="text" value="${escapeHtml(selectedBubble.speaker)}" />
        </div>

        <label class="toolbar-checkbox" style="justify-content:flex-start;">
          <input type="checkbox" id="bbl-locked" ${selectedBubble.positionLocked ? 'checked' : ''} />
          Fixer la position de la bulle
        </label>

        <div class="field">
          <label for="bbl-text">Texte</label>
          <textarea id="bbl-text" class="textarea" rows="3">${escapeHtml(selectedBubble.text)}</textarea>
        </div>

        <div class="grid-2">
          <div class="field">
            <label for="bbl-font">Taille police (<span class="tabular">${selectedBubble.fontSize}</span>)</label>
            <input id="bbl-font" type="range" min="10" max="28" step="1" value="${selectedBubble.fontSize}" />
          </div>
          <div class="field">
            <label for="bbl-align">Alignement</label>
            <select id="bbl-align" class="select">
              <option value="center" ${selectedBubble.align === 'center' ? 'selected' : ''}>Centré</option>
              <option value="left" ${selectedBubble.align === 'left' ? 'selected' : ''}>Gauche</option>
              <option value="right" ${selectedBubble.align === 'right' ? 'selected' : ''}>Droite</option>
            </select>
          </div>
        </div>

        <button type="button" class="btn btn-sm" id="btn-bbl-llm">Reformuler via LLM</button>
        <div id="bbl-ai-status" class="status-banner" hidden></div>
      </div>

      <div class="inspector-group">
        <button type="button" class="btn btn-danger btn-sm" id="btn-delete-bubble">Supprimer cette bulle</button>
      </div>
    `;
  }

  if (!activePage) return '';
  const formatChoices = ['bd', 'manga', 'webtoon'];
  if (ws.project.format === 'comics') formatChoices.unshift('comics');
  return `
    <div class="inspector-group">
      <h3 class="inspector-title">Projet</h3>
      <div class="field">
        <label for="proj-format">Format éditorial (modifiable)</label>
        <select id="proj-format" class="select">
          ${formatChoices
            .map(
              (id) =>
                `<option value="${id}" ${ws.project.format === id ? 'selected' : ''}>${
                  id === 'bd'
                    ? 'BD franco-belge'
                    : id === 'manga'
                    ? 'Manga (RTL)'
                    : id === 'webtoon'
                    ? 'Webtoon vertical'
                    : 'Comics US'
                }</option>`
            )
            .join('')}
        </select>
      </div>
    </div>

    <div class="inspector-group">
      <h3 class="inspector-title">Propriétés de la planche</h3>
      <div class="field">
        <label for="pg-title">Titre de la planche</label>
        <input id="pg-title" class="input" type="text" value="${escapeHtml(activePage.title)}" />
      </div>
      <div class="field">
        <label for="pg-notes">Notes de mise en page</label>
        <textarea id="pg-notes" class="textarea" rows="3">${escapeHtml(activePage.notes)}</textarea>
      </div>
      <div class="grid-2">
        <div class="field">
          <label for="pg-margin">Marge (px)</label>
          <input id="pg-margin" class="input tabular" type="number" min="0" max="160" value="${activePage.margin}" />
        </div>
        <div class="field">
          <label for="pg-gutter">Gouttière (px)</label>
          <input id="pg-gutter" class="input tabular" type="number" min="4" max="120" value="${activePage.gutter}" />
        </div>
      </div>
      <div class="field">
        <label for="sel-reading-dir">Sens de lecture du projet</label>
        <select id="sel-reading-dir" class="select">
          <option value="ltr" ${ws.project.readingDirection === 'ltr' ? 'selected' : ''}>Gauche → Droite (BD)</option>
          <option value="rtl" ${ws.project.readingDirection === 'rtl' ? 'selected' : ''}>Droite → Gauche (Manga)</option>
          <option value="ttb" ${ws.project.readingDirection === 'ttb' ? 'selected' : ''}>Vertical (Webtoon)</option>
        </select>
      </div>
    </div>

    <div class="inspector-group">
      <p style="margin:0;font-size:12px;color:var(--ink-secondary);">
        Mode Redimensionner : taille, sommets obliques et courbures. Mode Déplacer : recadrer l'image dans sa case. Clic droit sur tout élément pour plus d'actions.
      </p>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button type="button" class="btn btn-sm" id="btn-board-add-chapter">+ Chapitre</button>
        ${
          ws.pages.length > 1
            ? `<button type="button" class="btn btn-danger btn-sm" id="btn-delete-page">Supprimer planche</button>`
            : ''
        }
      </div>
    </div>
  `;
}

function updateLiveShapeInDom(
  container,
  panel,
  vertices,
  edgeCurves,
  cornerRadii = panel.cornerRadii,
  edgeModes = null,
  contentW = 450,
  contentH = 650
) {
  const clipPathEl = container.querySelector(`#clip-path-${panel.id}`);
  const outlinePathEl = container.querySelector(`[data-outline-path="${panel.id}"]`);
  const fillPathEl = container.querySelector(`[data-fill-path="${panel.id}"]`);
  const outlineSvgEl = outlinePathEl?.closest('.board-panel-outline-svg');
  const fillSvgEl = fillPathEl?.closest('.board-panel-fill-svg');
  const surfaceEl = container.querySelector(`[data-panel-surface="${panel.id}"]`);
  if (!surfaceEl) return;
  const panelEl = surfaceEl.closest('[data-panel-id]');

  const panelPxW = Math.max(1, ((panel.w || 1) / 100) * contentW);
  const panelPxH = Math.max(1, ((panel.h || 1) / 100) * contentH);
  const activeVerts = panel.clipPolygon
    ? vertices || parsePolygonVertices(panel.clipPolygon)
    : [
        [0, 0],
        [100, 0],
        [100, 100],
        [0, 100],
      ];
  const radii = panel.clipPolygon
    ? parseVertexRadii(cornerRadii, activeVerts.length)
    : parseCornerRadii(cornerRadii);
  const activeCurves = edgeCurves || parseEdgeCurves(panel.edgeCurves, activeVerts.length);
  const activeModes = parseEdgeModes(edgeModes ?? panel.edgeModes, activeVerts.length);
  const synthetic = {
    ...panel,
    clipPolygon: panel.clipPolygon ? formatPolygonVertices(activeVerts) : null,
    edgeCurves: JSON.stringify(activeCurves),
    edgeModes: formatEdgeModes(activeModes, activeVerts.length),
    cornerRadii: panel.clipPolygon ? formatVertexRadii(radii) : formatCornerRadii(radii),
  };

  if (!hasNonDefaultShape(synthetic)) {
    if (fillSvgEl) fillSvgEl.setAttribute('hidden', '');
    if (outlineSvgEl) outlineSvgEl.setAttribute('hidden', '');
    if (clipPathEl) clipPathEl.removeAttribute('transform');
    const borderPx = surfaceEl.dataset.borderPx || '2';
    const borderRad = surfaceEl.dataset.borderRadius || '2';
    surfaceEl.style.clipPath = '';
    surfaceEl.style.border = `${borderPx}px solid #18181b`;
    surfaceEl.style.borderRadius = `${borderRad}px`;
    surfaceEl.style.left = '';
    surfaceEl.style.top = '';
    surfaceEl.style.width = '';
    surfaceEl.style.height = '';
    surfaceEl.style.right = '';
    surfaceEl.style.bottom = '';
    if (panelEl) panelEl.style.pointerEvents = '';
    resyncSurfaceArtworks(surfaceEl, synthetic, panelPxW, panelPxH);
    return;
  }

  let pathPx;
  if (synthetic.clipPolygon) {
    const vertRadii = parseVertexRadii(radii, activeVerts.length);
    pathPx = buildPanelSvgPathData(activeVerts, activeCurves, panelPxW, panelPxH, activeModes, vertRadii);
  } else {
    pathPx = buildRectShapePathData(radii, activeCurves, activeModes, panelPxW, panelPxH);
  }

  const vb = `0 0 ${panelPxW.toFixed(2)} ${panelPxH.toFixed(2)}`;
  if (fillSvgEl) {
    fillSvgEl.setAttribute('viewBox', vb);
    fillSvgEl.removeAttribute('hidden');
  }
  if (outlineSvgEl) {
    outlineSvgEl.setAttribute('viewBox', vb);
    outlineSvgEl.removeAttribute('hidden');
  }
  if (clipPathEl) clipPathEl.setAttribute('d', pathPx);
  if (fillPathEl) fillPathEl.setAttribute('d', pathPx);
  if (outlinePathEl) outlinePathEl.setAttribute('d', pathPx);
  surfaceEl.style.border = 'none';
  surfaceEl.style.borderRadius = '0';
  surfaceEl.style.clipPath = `url(#clip-${panel.id})`;
  if (panelEl) panelEl.style.pointerEvents = 'none';

  // Keep the surface (image) extended over outward bulges while dragging,
  // preserving overflow:hidden so artworks crop cleanly to the panel shape.
  const ov = computePanelShapeOverflow(synthetic, panelPxW, panelPxH);
  const hasOverflow = ov.left > 0 || ov.top > 0 || ov.right > 0 || ov.bottom > 0;
  if (clipPathEl) {
    clipPathEl.setAttribute('transform', buildClipPathTransform(ov, panelPxW, panelPxH));
  }
  surfaceEl.style.left = hasOverflow ? `${-ov.left}%` : '';
  surfaceEl.style.top = hasOverflow ? `${-ov.top}%` : '';
  surfaceEl.style.width = hasOverflow ? `${100 + ov.left + ov.right}%` : '';
  surfaceEl.style.height = hasOverflow ? `${100 + ov.top + ov.bottom}%` : '';
  surfaceEl.style.right = hasOverflow ? 'auto' : '';
  surfaceEl.style.bottom = hasOverflow ? 'auto' : '';
  const surfW = panelPxW * (1 + (ov.left + ov.right) / 100);
  const surfH = panelPxH * (1 + (ov.top + ov.bottom) / 100);
  resyncSurfaceArtworks(surfaceEl, synthetic, surfW, surfH);
}

function mergePanelUpdates(...lists) {
  const map = new Map();
  for (const list of lists) {
    for (const item of list || []) {
      const current = map.get(item.id) || {};
      map.set(item.id, { ...current, ...item.patch });
    }
  }
  return Array.from(map.entries()).map(([id, patch]) => ({ id, patch }));
}

// Recalage complet après chaque déformation : rejoue les mises à jour sur les
// cases en mémoire, puis remet à l'écart canonique toute ligne de gouttière
// proche (écarts dérivés et chevauchements compris) avant la sauvegarde. La
// case déformée est ancrée : elle définit le nouvel état et n'est jamais
// reposée elle-même.
function withCanonicalRealignment(pagePanels, updates, anchoredPanelId, gapPct) {
  const patched = pagePanels.map((p) => {
    const u = (updates || []).find((v) => v.id === p.id);
    return u ? { ...p, ...u.patch } : p;
  });
  return mergePanelUpdates(
    updates,
    computeCanonicalGapRealignment(patched, [anchoredPanelId], { gapPct })
  );
}

// Applique des mises à jour sur des copies en mémoire (positions/formes) pour
// que les calculs suivants voient la géométrie patchée.
function patchPanelsLocally(pagePanels, updates) {
  const map = new Map((updates || []).map((u) => [u.id, u.patch]));
  return pagePanels.map((p) => (map.has(p.id) ? { ...p, ...map.get(p.id) } : p));
}

// Mises à jour auto des cases après un déplacement/redimensionnement : chaque
// case déformée (la case déplacée d'abord, puis toute autre source déformée)
// redérive ses conversions « excroissance » contre la géométrie à jour — une
// case convertie reprend la forme du profil à la nouvelle position relative,
// et une conversion dont la source ne fait plus face repasse en rectangle
// simple (computeOrphanedConversionRestores).
function computeMoveShapeRefresh(
  panels,
  movedPanelId,
  { fixedGap, gapPct, pageWidth = 100, pageHeight = 100 }
) {
  if (!fixedGap) return [];
  if (!panels.some((p) => p.id === movedPanelId)) return [];
  const sources = [movedPanelId];
  for (const p of panels) {
    if (p.id === movedPanelId) continue;
    const n = parsePolygonVertices(p.clipPolygon).length;
    const curves = parseEdgeCurves(p.edgeCurves, n);
    if (!curves.some((c) => Math.abs(c) > 0.15)) continue;
    sources.push(p.id);
  }
  const lists = [];
  for (const srcId of sources) {
    const p = panels.find((q) => q.id === srcId);
    if (!p) continue;
    const n = parsePolygonVertices(p.clipPolygon).length;
    const curves = parseEdgeCurves(p.edgeCurves, n);
    const modes = parseEdgeModes(p.edgeModes, n);
    const radii = parseCornerRadii(p.cornerRadii);
    lists.push(
      computeRectShapeSiblingAdaptation(panels, srcId, curves, radii, {
        fixedGap,
        gapPct,
        edgeModes: modes,
        prevCurves: curves,
        pageWidth,
        pageHeight,
      })
    );
  }
  const shapeSibs = mergePanelUpdates(...lists);
  const followed = new Set(shapeSibs.map((u) => u.id));
  const orphans = computeOrphanedConversionRestores(panels, { gapPct }).filter(
    (u) => !followed.has(u.id)
  );
  return mergePanelUpdates(shapeSibs, orphans);
}

function applyLiveSiblingUpdate(container, pagePanels, update, contentW, contentH) {
  const panelEl = container.querySelector(`[data-panel-id="${update.id}"]`);
  const panel = pagePanels.find((p) => p.id === update.id);
  if (!panelEl || !panel) return;
  const patch = update.patch || {};
  const effective = { ...panel, ...patch };
  if (
    patch.x !== undefined ||
    patch.y !== undefined ||
    patch.w !== undefined ||
    patch.h !== undefined
  ) {
    panelEl.style.left = `${effective.x}%`;
    panelEl.style.top = `${effective.y}%`;
    panelEl.style.width = `${effective.w}%`;
    panelEl.style.height = `${effective.h}%`;
  }
  const verts = parsePolygonVertices(effective.clipPolygon);
  const curves = parseEdgeCurves(effective.edgeCurves, verts.length);
  const radii = effective.clipPolygon
    ? parseVertexRadii(effective.cornerRadii, verts.length)
    : parseCornerRadii(effective.cornerRadii);
  const modes = parseEdgeModes(effective.edgeModes, verts.length);
  updateLiveShapeInDom(container, effective, verts, curves, radii, modes, contentW, contentH);
}

function bindBoardEvents(
  container,
  state,
  ws,
  activePage,
  pagePanels,
  pageBubbles,
  selectedPanel,
  selectedBubble,
  contentW,
  contentH,
  actions
) {
  const boardMode = state.boardMode || 'resize';
  const fixedGap = state.fixedGap !== false;
  // Canonical fixed gap for this page: same value for every panel/direction,
  // derived from the page gutter — never from current panel spacing.
  const gapPct = fixedGapPctForPage(activePage);

  // Page tabs & top toolbar
  container.querySelector('[data-go-home]')?.addEventListener('click', () => actions.goHome());

  container.querySelectorAll('[data-select-page]').forEach((btn) => {
    btn.addEventListener('click', () => actions.selectPage(btn.dataset.selectPage));
  });

  container.querySelectorAll('[data-board-mode]').forEach((btn) => {
    btn.addEventListener('click', () => actions.setBoardMode(btn.dataset.boardMode));
  });

  container.querySelector('#chk-fixed-gap')?.addEventListener('change', (e) => {
    actions.setFixedGap(e.target.checked);
  });

  container.querySelector('#board-zoom-select')?.addEventListener('change', (e) => {
    actions.setBoardZoom(Number(e.target.value));
  });

  container.querySelector('#btn-board-undo')?.addEventListener('click', () => {
    actions.undo?.();
  });
  container.querySelector('#btn-board-redo')?.addEventListener('click', () => {
    actions.redo?.();
  });

  container.querySelectorAll('[data-close-dock]').forEach((btn) => {
    btn.addEventListener('click', () => actions.toggleDock(btn.dataset.closeDock, false));
  });

  container.querySelectorAll('[data-open-dock]').forEach((btn) => {
    btn.addEventListener('click', () => actions.toggleDock(btn.dataset.openDock, true));
  });

  container.querySelectorAll('[data-media-tab]').forEach((btn) => {
    btn.addEventListener('click', () => actions.setMediaTab(btn.dataset.mediaTab));
  });

  container.querySelectorAll('[data-right-tab]').forEach((btn) => {
    btn.addEventListener('click', () => actions.setRightTab(btn.dataset.rightTab));
  });

  container.querySelector('#btn-board-add-page')?.addEventListener('click', async () => {
    const ch = ws.chapters[0];
    if (!ch) return;
    try {
      const res = await apiRequest('POST', `/api/chapters/${encodeURIComponent(ch.id)}/pages`, {});
      await actions.refreshWorkspace(res.page.id);
      showToast('Nouvelle planche ajoutée.', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  container.querySelector('#btn-add-panel')?.addEventListener('click', async () => {
    if (!activePage) return;
    try {
      const res = await apiRequest('POST', `/api/pages/${encodeURIComponent(activePage.id)}/panels`, {
        autoPlace: true,
      });
      actions.selectPanel(res.panel.id, false);
      await actions.refreshWorkspace(activePage.id);
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Left MEDIA Dock: upload, click-to-assign, dragstart, and right-click context menu
  container.querySelector('#dock-media-upload')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const currentTab = container.querySelector('.dock-subtab.is-active')?.dataset.mediaTab || 'all';
    const category = currentTab === 'all' ? 'panel' : currentTab;
    try {
      const dataBase64 = await readFileAsBase64(file);
      const res = await apiRequest('POST', `/api/projects/${encodeURIComponent(ws.project.id)}/media`, {
        pageNumber: activePage?.pageNumber || 0,
        category,
        title: file.name.replace(/\.[^.]+$/, ''),
        fileName: file.name,
        mimeType: file.type,
        dataBase64,
      });
      showToast(`Média enregistré (${res.asset.relativePath}).`, 'success');
      await actions.refreshWorkspace(activePage?.id);
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Explicit permanent library deletion (context menu only, confirmed via
  // in-app modal): detaches panels/cover then removes the file from disk.
  const deleteMediaAssetById = (assetId) => {
    const asset = ws.mediaAssets.find((m) => m.id === assetId);
    const label = asset?.title || asset?.relativePath?.split('/').pop() || 'ce média';
    openModal({
      title: 'Supprimer de la bibliothèque',
      bodyHtml: `
        <p style="margin:0 0 10px;">Voulez-vous supprimer définitivement <strong>${escapeHtml(label)}</strong> de la bibliothèque du projet&nbsp;?</p>
        <p class="meta-line" style="margin:0 0 16px;">L’image sera retirée de toutes les cases qui l’utilisent et supprimée du disque.</p>
        <div style="display:flex;justify-content:flex-end;gap:8px;">
          <button type="button" class="btn" id="btn-cancel-delete-media">Annuler</button>
          <button type="button" class="btn btn-danger" id="btn-confirm-delete-media">Supprimer définitivement</button>
        </div>
      `,
      onMount(dialog, close) {
        dialog.querySelector('#btn-cancel-delete-media')?.addEventListener('click', close);
        dialog.querySelector('#btn-confirm-delete-media')?.addEventListener('click', async () => {
          close();
          try {
            await apiRequest('DELETE', `/api/media/${encodeURIComponent(assetId)}`);
            showToast('Média supprimé de la bibliothèque.', 'success');
            await actions.refreshWorkspace(activePage?.id);
          } catch (err) {
            showToast(err.message, 'error');
          }
        });
      },
    });
  };

  // Adds a library media as a new compositing layer on an existing panel and
  // selects it. Used by drag & drop (on an already composed panel) and by the
  // media context menu, so stacking works without going through the inspector.
  const addMediaLayerToPanel = async (panel, mediaId) => {
    if (!panel) return null;
    const layers = (panel.imageLayers || []).map((layer) => ({ ...layer }));
    if (layers.length >= MAX_PANEL_LAYERS) {
      showToast(`Limite de ${MAX_PANEL_LAYERS} couches atteinte pour cette case.`);
      return null;
    }
    const newLayer = {
      id: makeLayerId(layers.length),
      mediaId,
      fit: 'contain',
      zoom: 1,
      offsetX: 0,
      offsetY: 0,
    };
    try {
      await apiRequest('PATCH', `/api/panels/${encodeURIComponent(panel.id)}`, {
        imageLayers: [...layers, newLayer],
      });
      // selectPanel clears any previous layer selection: set it afterwards.
      actions.selectPanel(panel.id, false);
      state.selectedLayerId = newLayer.id;
      await actions.refreshWorkspace(activePage?.id);
      return newLayer;
    } catch (err) {
      showToast(err.message, 'error');
      return null;
    }
  };

  const syncInspectorZoomFields = (isLayer, nextZoom) => {
    if (isLayer) {
      const range = container.querySelector('#pnl-layer-zoom');
      const num = container.querySelector('#pnl-layer-zoom-num');
      const lbl = container.querySelector('#pnl-layer-zoom-value');
      const rowZoom = container.querySelector('.layer-row.is-selected:not(.is-base-row) .layer-row-zoom');
      if (range) range.value = String(nextZoom);
      if (num) num.value = String(nextZoom);
      if (lbl) lbl.textContent = `${nextZoom}×`;
      if (rowZoom) rowZoom.textContent = `${nextZoom}×`;
    } else {
      const range = container.querySelector('#pnl-zoom');
      const num = container.querySelector('#pnl-zoom-num');
      const lbl = container.querySelector('#pnl-zoom-value');
      const rowZoom = container.querySelector('.layer-row.is-base-row .layer-row-zoom');
      if (range) range.value = String(nextZoom);
      if (num) num.value = String(nextZoom);
      if (lbl) lbl.textContent = `${nextZoom}×`;
      if (rowZoom) rowZoom.textContent = `${nextZoom}×`;
    }
  };

  // Populate natural image dimensions cache on load and keep DOM boxes synced
  // with Canvas compositor geometry even before the user edits zoom/offset.
  const syncImgElement = (imgEl) => {
    const surface = imgEl.closest('[data-panel-surface]');
    const panelId = surface?.dataset.panelSurface;
    const panel = pagePanels.find((p) => p.id === panelId);
    if (!panel) return;
    const panelEl = surface.closest('[data-panel-id]');
    const { surfW, surfH } = getPanelSurfaceDims(panel, contentW, contentH);
    const layerId = imgEl.dataset.layerId;
    if (layerId) {
      const layer = (panel.imageLayers || []).find((l) => l.id === layerId);
      if (!layer) return;
      const url = layer.mediaPath ? resolveMediaUrl(layer.mediaPath) : '';
      const model = {
        fit: layer.fit === 'cover' ? 'cover' : 'contain',
        zoom: layer.zoom ?? 1,
        offsetX: layer.offsetX || 0,
        offsetY: layer.offsetY || 0,
      };
      applyArtworkBoxToEl(imgEl, url, surfW, surfH, model);
      if (selectedPanel?.id === panelId && state.selectedLayerId === layerId) {
        const label =
          layer.mediaTitle || (layer.mediaPath || '').split('/').pop() || 'Couche';
        syncTransformBoxDom(panelEl, panel, contentW, contentH, imgEl, url, model, label);
      }
    } else if (panel.mediaId) {
      const url = panel.mediaPath ? resolveMediaUrl(panel.mediaPath) : '';
      const model = {
        fit: panel.imageFit === 'contain' ? 'contain' : 'cover',
        zoom: panel.imageZoom ?? 1,
        offsetX: panel.imageOffsetX || 0,
        offsetY: panel.imageOffsetY || 0,
      };
      applyArtworkBoxToEl(imgEl, url, surfW, surfH, model);
      if (
        selectedPanel?.id === panelId &&
        !state.selectedLayerId &&
        (!panel.mediaAnchor || panel.mediaAnchor === 'free')
      ) {
        syncTransformBoxDom(panelEl, panel, contentW, contentH, imgEl, url, model, 'Fond');
      }
    }
  };

  container.querySelectorAll('.board-panel-media, .board-panel-layer').forEach((imgEl) => {
    if (imgEl.complete && imgEl.naturalWidth > 0) {
      syncImgElement(imgEl);
    } else {
      imgEl.addEventListener('load', () => syncImgElement(imgEl), { once: true });
    }
  });

  container.querySelectorAll('[data-media-card]').forEach((card) => {
    const mediaId = card.dataset.mediaCard;
    const asset = ws.mediaAssets.find((m) => m.id === mediaId);
    card.addEventListener('dragstart', (e) => {
      e.dataTransfer?.setData('application/x-ac-media', mediaId);
    });
    card.addEventListener('click', async () => {
      // Blur the dock card immediately so pressing Suppr afterwards acts on
      // the placed board artwork rather than staying trapped on a sidebar button.
      card.blur();
      const target =
        selectedPanel ||
        pagePanels.find((p) => !p.mediaId && !(p.imageLayers || []).length) ||
        pagePanels[0];
      if (!target) {
        showToast('Ajoutez d’abord une case sur la planche.');
        return;
      }
      const hasArtwork =
        Boolean(target.mediaId) ||
        (Array.isArray(target.imageLayers) && target.imageLayers.length > 0);
      if (hasArtwork) {
        const layer = await addMediaLayerToPanel(target, mediaId);
        if (layer) {
          showToast(`Couche superposée sur la case ${target.sortOrder}.`, 'success');
        }
        return;
      }
      try {
        await apiRequest('PATCH', `/api/panels/${encodeURIComponent(target.id)}`, { mediaId });
        actions.selectBaseArtwork(target.id, false);
        await actions.refreshWorkspace(activePage?.id);
        showToast(`Visuel posé sur la case ${target.sortOrder}.`, 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
    card.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openContextMenu(e.clientX, e.clientY, asset?.title || 'Média', [
        {
          label: 'Superposer dans la case active (couche)',
          onSelect: async () => {
            const target =
              selectedPanel ||
              pagePanels.find((p) => !p.mediaId && !(p.imageLayers || []).length) ||
              pagePanels[0];
            if (!target) {
              showToast('Ajoutez d’abord une case sur la planche.');
              return;
            }
            const layer = await addMediaLayerToPanel(target, mediaId);
            if (layer) {
              showToast(`Couche superposée sur la case ${target.sortOrder}.`, 'success');
            }
          },
        },
        {
          label: 'Définir comme image de fond',
          onSelect: async () => {
            const target = selectedPanel || pagePanels.find((p) => !p.mediaId) || pagePanels[0];
            if (!target) {
              showToast('Ajoutez d’abord une case sur la planche.');
              return;
            }
            await apiRequest('PATCH', `/api/panels/${encodeURIComponent(target.id)}`, { mediaId });
            actions.selectBaseArtwork(target.id, false);
            await actions.refreshWorkspace(activePage?.id);
            showToast(`Image de fond définie sur la case ${target.sortOrder}.`, 'success');
          },
        },
        {
          label: 'Éditer avec IA (workflow I2I)',
          onSelect: () => actions.openChatWithMedia(mediaId, selectedPanel?.id || null, { i2i: true }),
        },
        { separator: true },
        {
          label: 'Supprimer définitivement de la bibliothèque',
          danger: true,
          onSelect: () => deleteMediaAssetById(mediaId),
        },
      ]);
    });
  });

  container.querySelectorAll('[data-stack-media]').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      btn.blur();
      const mediaId = btn.dataset.stackMedia;
      const target =
        selectedPanel ||
        pagePanels.find((p) => !p.mediaId && !(p.imageLayers || []).length) ||
        pagePanels[0];
      if (!target) {
        showToast('Ajoutez d’abord une case sur la planche.');
        return;
      }
      const layer = await addMediaLayerToPanel(target, mediaId);
      if (layer) {
        showToast(`Couche superposée sur la case ${target.sortOrder}.`, 'success');
      }
    });
  });

  // Panel drop targets for media cards AND right-click context menu on panels
  container.querySelectorAll('[data-panel-surface]').forEach((surface) => {
    const panelId = surface.dataset.panelSurface;
    const parentEl = surface.closest('[data-panel-id]');

    surface.addEventListener('dragover', (e) => {
      if (e.dataTransfer?.types?.includes('application/x-ac-media')) {
        e.preventDefault();
        parentEl?.classList.add('is-drop-target');
      }
    });
    surface.addEventListener('dragleave', () => {
      parentEl?.classList.remove('is-drop-target');
    });
    surface.addEventListener('drop', async (e) => {
      const mediaId = e.dataTransfer?.getData('application/x-ac-media');
      parentEl?.classList.remove('is-drop-target');
      if (!mediaId) return;
      e.preventDefault();
      e.stopPropagation();
      const panel = pagePanels.find((p) => p.id === panelId);
      if (!panel) return;
      // A case already holding artwork composes: dropping another image stacks
      // it as a layer instead of replacing what is there. Shift/Alt force the
      // layer behaviour even on an empty panel.
      const hasArtwork =
        Boolean(panel.mediaId) || (Array.isArray(panel.imageLayers) && panel.imageLayers.length > 0);
      if (hasArtwork || e.shiftKey || e.altKey) {
        try {
          const layer = await addMediaLayerToPanel(panel, mediaId);
          if (layer) {
            showToast(`Couche ajoutée à la case ${panel.sortOrder}.`, 'success');
          }
        } catch (err) {
          showToast(err.message, 'error');
        }
        return;
      }
      try {
        await apiRequest('PATCH', `/api/panels/${encodeURIComponent(panelId)}`, { mediaId });
        actions.selectBaseArtwork(panelId, false);
        await actions.refreshWorkspace(activePage?.id);
        showToast('Visuel assigné à la case.', 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    // Wheel over a case scales what is under the cursor in Déplacer mode
    // (alpha-aware hit-test for PNG transparent layers). Down reduces, up enlarges.
    let wheelTimer = null;
    surface.addEventListener(
      'wheel',
      (e) => {
        if (boardMode !== 'move') return;
        const panel = pagePanels.find((p) => p.id === panelId);
        if (!panel) return;
        const hit = pickPanelArtworkAtPoint(surface, e.clientX, e.clientY, panel);
        if (!hit) return;
        e.preventDefault();
        const factor = Math.exp(-e.deltaY * 0.0015);
        const { surfW, surfH } = getPanelSurfaceDims(panel, contentW, contentH);

        if (hit.type === 'layer') {
          const layer = hit.layer;
          const nextZoom = clampArtworkZoom(Number(layer.zoom ?? 1) * factor);
          layer.zoom = nextZoom;
          const url = layer.mediaPath ? resolveMediaUrl(layer.mediaPath) : '';
          const model = {
            fit: layer.fit === 'cover' ? 'cover' : 'contain',
            zoom: nextZoom,
            offsetX: layer.offsetX || 0,
            offsetY: layer.offsetY || 0,
          };
          applyArtworkBoxToEl(hit.imgEl, url, surfW, surfH, model);
          actions.selectPanel(panelId, false);
          actions.selectLayer(layer.id, false);
          if (selectedPanel?.id === panelId && state.selectedLayerId === layer.id) {
            const label =
              layer.mediaTitle || (layer.mediaPath || '').split('/').pop() || 'Couche';
            syncTransformBoxDom(parentEl, panel, contentW, contentH, hit.imgEl, url, model, label);
          }
          syncInspectorZoomFields(true, nextZoom);
        } else {
          const nextZoom = clampArtworkZoom(Number(panel.imageZoom ?? 1) * factor);
          panel.imageZoom = nextZoom;
          const url = panel.mediaPath ? resolveMediaUrl(panel.mediaPath) : '';
          const model = {
            fit: panel.imageFit === 'contain' ? 'contain' : 'cover',
            zoom: nextZoom,
            offsetX: panel.imageOffsetX || 0,
            offsetY: panel.imageOffsetY || 0,
          };
          applyArtworkBoxToEl(hit.imgEl, url, surfW, surfH, model);
          actions.selectBaseArtwork(panelId, false);
          if (selectedPanel?.id === panelId && !state.selectedLayerId) {
            syncTransformBoxDom(parentEl, panel, contentW, contentH, hit.imgEl, url, model, 'Fond');
          }
          syncInspectorZoomFields(false, nextZoom);
        }
        clearTimeout(wheelTimer);
        wheelTimer = setTimeout(async () => {
          try {
            if (hit.type === 'layer') {
              await apiRequest('PATCH', `/api/panels/${encodeURIComponent(panelId)}`, {
                imageLayers: (panel.imageLayers || []).map((l) => ({ ...l })),
              });
            } else {
              await apiRequest('PATCH', `/api/panels/${encodeURIComponent(panelId)}`, {
                imageZoom: Number(panel.imageZoom ?? 1),
              });
            }
            await actions.refreshWorkspace(activePage?.id);
          } catch (err) {
            showToast(err.message, 'error');
          }
        }, 350);
      },
      { passive: false }
    );

    surface.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const panel = pagePanels.find((p) => p.id === panelId);
      if (!panel) return;
      actions.selectPanel(panelId, false);

      const items = [
        {
          label: 'Scinder en deux (vertical)',
          onSelect: async () => {
            const res = await apiRequest('POST', `/api/panels/${encodeURIComponent(panelId)}/split`, {
              mode: 'vertical',
            });
            actions.selectPanel(res.panel.id, false);
            await actions.refreshWorkspace(activePage?.id);
            showToast('Case scindée verticalement.', 'success');
          },
        },
        {
          label: 'Scinder en deux (horizontal)',
          onSelect: async () => {
            const res = await apiRequest('POST', `/api/panels/${encodeURIComponent(panelId)}/split`, {
              mode: 'horizontal',
            });
            actions.selectPanel(res.panel.id, false);
            await actions.refreshWorkspace(activePage?.id);
            showToast('Case scindée horizontalement.', 'success');
          },
        },
        {
          label: 'Scinder en deux (diagonale)',
          onSelect: async () => {
            const res = await apiRequest('POST', `/api/panels/${encodeURIComponent(panelId)}/split`, {
              mode: 'diagonal',
            });
            actions.selectPanel(res.panel.id, false);
            await actions.refreshWorkspace(activePage?.id);
            showToast('Case scindée en diagonale.', 'success');
          },
        },
      ];

      const editableMediaId =
        panel.mediaId ||
        (Array.isArray(panel.imageLayers) && panel.imageLayers.length > 0
          ? panel.imageLayers[panel.imageLayers.length - 1].mediaId
          : null);

      if (editableMediaId) {
        items.push({ separator: true });
        items.push({
          label: 'Éditer l’image avec IA (I2I)',
          onSelect: () => actions.openChatWithMedia(editableMediaId, panel.id, { i2i: true }),
        });
      }

      if (panel.mediaId) {
        items.push({
          label: `${panel.mediaAnchor === 'center' ? '✓ ' : ''}Fixer position : centre du décor`,
          onSelect: async () => {
            await apiRequest('PATCH', `/api/panels/${encodeURIComponent(panelId)}`, {
              mediaAnchor: 'center',
              imageOffsetX: 0,
              imageOffsetY: 0,
            });
            await actions.refreshWorkspace(activePage?.id);
            showToast('Média fixé au centre de la case.', 'success');
          },
        });
        items.push({
          label: `${panel.mediaAnchor === 'locked' ? '✓ ' : ''}Fixer la position relative actuelle`,
          onSelect: async () => {
            await apiRequest('PATCH', `/api/panels/${encodeURIComponent(panelId)}`, {
              mediaAnchor: 'locked',
            });
            await actions.refreshWorkspace(activePage?.id);
            showToast('Position relative du média fixée.', 'success');
          },
        });
        if (panel.mediaAnchor !== 'free') {
          items.push({
            label: 'Libérer la position du média',
            onSelect: async () => {
              await apiRequest('PATCH', `/api/panels/${encodeURIComponent(panelId)}`, {
                mediaAnchor: 'free',
              });
              await actions.refreshWorkspace(activePage?.id);
              showToast('Position du média libérée.');
            },
          });
        }
        items.push({
          label: 'Retirer l’image de fond',
          onSelect: async () => {
            await apiRequest('PATCH', `/api/panels/${encodeURIComponent(panelId)}`, {
              mediaId: null,
              imageZoom: 1,
              imageOffsetX: 0,
              imageOffsetY: 0,
            });
            actions.selectPanel(panelId, false);
            await actions.refreshWorkspace(activePage?.id);
            showToast('Image de fond retirée de la case (conservée dans la bibliothèque).');
          },
        });
      }

      if (panel.clipPolygon) {
        items.push({ separator: true });
        items.push({
          label: 'Incliner la coupe à 45°',
          onSelect: async () => {
            const verts = parsePolygonVertices(panel.clipPolygon);
            const edgeIdx = findObliqueEdgeIndex(verts);
            if (edgeIdx < 0) return;
            const nextVerts = setEdgeInclinationDeg(
              verts.map((v) => [...v]),
              edgeIdx,
              45
            );
            const curves = parseEdgeCurves(panel.edgeCurves, nextVerts.length);
            const sibUpdates = computeObliqueSiblingAdaptation(
              pagePanels,
              panelId,
              verts,
              nextVerts,
              curves,
              { fixedGap, gapPct }
            );
            await apiRequest(
              'PATCH',
              `/api/pages/${encodeURIComponent(activePage.id)}/panels/batch`,
              {
                updates: mergePanelUpdates(
                  [
                    {
                      id: panelId,
                      patch: { clipPolygon: formatPolygonVertices(nextVerts) },
                    },
                  ],
                  sibUpdates
                ),
              }
            );
            await actions.refreshWorkspace(activePage?.id);
            showToast('Coupe inclinée à 45°.', 'success');
          },
        });
      }

      if (!panel.clipPolygon) {
        items.push({ separator: true });
        items.push({
          label: 'Arrondir les quatre coins',
          onSelect: async () => {
            const radii = [12, 12, 12, 12];
            const sibUpdates = computeRectShapeSiblingAdaptation(
              pagePanels,
              panelId,
              [0, 0, 0, 0],
              radii,
              { fixedGap, gapPct, pageWidth: contentW, pageHeight: contentH }
            );
            await apiRequest(
              'PATCH',
              `/api/pages/${encodeURIComponent(activePage.id)}/panels/batch`,
              {
                updates: mergePanelUpdates(
                  [
                    {
                      id: panelId,
                      patch: {
                        cornerRadii: formatCornerRadii(radii),
                        edgeCurves: null,
                      },
                    },
                  ],
                  sibUpdates
                ),
              }
            );
            await actions.refreshWorkspace(activePage?.id);
            showToast('Coins arrondis.', 'success');
          },
        });
      }

      if (hasNonDefaultShape(panel)) {
        items.push({ separator: true });
        items.push({
          label: 'Rétablir bords droits',
          onSelect: async () => {
            await apiRequest('PATCH', `/api/panels/${encodeURIComponent(panelId)}`, {
              clipPolygon: null,
              edgeCurves: null,
              cornerRadii: null,
            });
            await actions.refreshWorkspace(activePage?.id);
            showToast('Bords droits rétablis.');
          },
        });
      }

      items.push({ separator: true });
      items.push({
        label: 'Inspecter la case',
        onSelect: () => {
          actions.selectPanel(panelId, false);
          actions.toggleDock('chat', true);
          actions.setRightTab('inspector');
        },
      });
      items.push({
        label: 'Supprimer la case',
        danger: true,
        onSelect: async () => {
          await apiRequest('DELETE', `/api/panels/${encodeURIComponent(panelId)}`);
          actions.clearSelection();
          await actions.refreshWorkspace(activePage?.id);
        },
      });

      openContextMenu(e.clientX, e.clientY, `Case ${panel.sortOrder}`, items);
    });
  });

  // Helper to create bubble at coordinates or inside active panel
  const createBubbleAt = async (type, xPct, yPct) => {
    if (!activePage) return;
    const defaultText =
      type === 'caption'
        ? 'Texte narratif…'
        : type === 'shout'
        ? 'CRAC !'
        : type === 'whisper'
        ? 'Chut…'
        : type === 'thought'
        ? 'Et si…'
        : 'Nouveau dialogue…';

    const w = type === 'caption' ? 32 : 28;
    const h = type === 'caption' ? 9 : 12;
    const x =
      xPct !== undefined
        ? Math.max(-w + 6, Math.min(94, Math.round((xPct - w / 2) * 10) / 10))
        : selectedPanel
        ? Math.min(94, selectedPanel.x + 4)
        : 22;
    const y =
      yPct !== undefined
        ? Math.max(-h + 3, Math.min(97, Math.round((yPct - h / 2) * 10) / 10))
        : selectedPanel
        ? Math.min(97, selectedPanel.y + 4)
        : 18;

    const hitPanel =
      xPct !== undefined && yPct !== undefined
        ? findPanelAtPoint(xPct, yPct, pagePanels)
        : selectedPanel || findPanelAtPoint(x + w / 2, y + h / 2, pagePanels);

    try {
      const res = await apiRequest('POST', `/api/pages/${encodeURIComponent(activePage.id)}/bubbles`, {
        panelId: hitPanel?.id || null,
        type,
        speaker: type === 'caption' ? 'Narrateur' : 'Personnage',
        text: defaultText,
        x,
        y,
        w,
        h,
        tailX: Math.min(96, x + w * 0.55),
        tailY: Math.min(96, y + h + 6),
      });
      actions.selectBubble(res.bubble.id, false);
      await actions.refreshWorkspace(activePage.id);
      if (hitPanel) {
        showToast(`Bulle assignée à la case ${hitPanel.sortOrder}.`, 'success');
      }
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  // BULLES Dock: click & drag
  container.querySelectorAll('[data-bubble-template]').forEach((btn) => {
    const bType = btn.dataset.bubbleTemplate;
    btn.addEventListener('dragstart', (e) => {
      e.dataTransfer?.setData('application/x-ac-bubble', bType);
    });
    btn.addEventListener('click', () => createBubbleAt(bType));
  });

  // Drop target on bristol content frame for bubbles
  const contentFrame = container.querySelector('#bristol-content-frame');
  if (contentFrame) {
    contentFrame.addEventListener('dragover', (e) => {
      if (e.dataTransfer?.types?.includes('application/x-ac-bubble')) {
        e.preventDefault();
      }
    });
    contentFrame.addEventListener('drop', async (e) => {
      const bType = e.dataTransfer?.getData('application/x-ac-bubble');
      if (!bType) return;
      e.preventDefault();
      const rect = contentFrame.getBoundingClientRect();
      const xPct = ((e.clientX - rect.left) / Math.max(1, rect.width)) * 100;
      const yPct = ((e.clientY - rect.top) / Math.max(1, rect.height)) * 100;
      await createBubbleAt(bType, xPct, yPct);
    });
  }

  // Clicking desk clears selection
  container.querySelector('#bristol-sheet')?.addEventListener('mousedown', (e) => {
    if (
      e.target.id === 'bristol-sheet' ||
      e.target.id === 'bristol-content-frame' ||
      e.target.classList.contains('bristol-margin-guide')
    ) {
      actions.clearSelection();
    }
  });

  // Corner scale handles for the active image/layer in Déplacer mode
  container.querySelectorAll('[data-scale-corner]').forEach((handle) => {
    handle.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      const panelId = handle.dataset.scalePanel;
      const layerId = handle.dataset.scaleLayer || '';
      const panel = pagePanels.find((p) => p.id === panelId);
      const panelEl = container.querySelector(`[data-panel-id="${CSS.escape(panelId)}"]`);
      const surface = panelEl?.querySelector(`[data-panel-surface="${CSS.escape(panelId)}"]`);
      if (!panel || !panelEl || !surface) return;

      const isLayer = Boolean(layerId);
      const layer = isLayer ? (panel.imageLayers || []).find((l) => l.id === layerId) : null;
      if (isLayer && !layer) return;
      if (!isLayer && !panel.mediaId) return;

      const targetImgEl = isLayer
        ? surface.querySelector(`[data-layer-id="${CSS.escape(layerId)}"]`)
        : surface.querySelector('.board-panel-media');
      const url = isLayer
        ? layer.mediaPath
          ? resolveMediaUrl(layer.mediaPath)
          : ''
        : panel.mediaPath
        ? resolveMediaUrl(panel.mediaPath)
        : '';
      const dims = getMediaDims(url, targetImgEl);
      if (!dims) return;

      const { surfW, surfH } = getPanelSurfaceDims(panel, contentW, contentH);
      const surfRect = surface.getBoundingClientRect();
      const origZoom = Number(isLayer ? layer.zoom ?? 1 : panel.imageZoom ?? 1);
      const model = {
        fit: isLayer
          ? layer.fit === 'cover'
            ? 'cover'
            : 'contain'
          : panel.imageFit === 'contain'
          ? 'contain'
          : 'cover',
        zoom: origZoom,
        offsetX: isLayer ? layer.offsetX || 0 : panel.imageOffsetX || 0,
        offsetY: isLayer ? layer.offsetY || 0 : panel.imageOffsetY || 0,
      };
      const baseRect = computeImageBoxRect(surfRect.width, surfRect.height, dims.w, dims.h, model);
      const centerX = surfRect.left + baseRect.centerX;
      const centerY = surfRect.top + baseRect.centerY;
      const startX = e.clientX;
      const startY = e.clientY;
      const labelText = isLayer
        ? layer.mediaTitle || (layer.mediaPath || '').split('/').pop() || 'Couche'
        : 'Fond';

      let latestZoom = origZoom;
      let changed = false;

      const onMove = (me) => {
        if (Math.hypot(me.clientX - startX, me.clientY - startY) > 1.5) changed = true;
        latestZoom = computeCornerScaleZoom(
          origZoom,
          centerX,
          centerY,
          startX,
          startY,
          me.clientX,
          me.clientY
        );
        const liveModel = { ...model, zoom: latestZoom };
        applyArtworkBoxToEl(targetImgEl, url, surfW, surfH, liveModel);
        syncTransformBoxDom(panelEl, panel, contentW, contentH, targetImgEl, url, liveModel, labelText);
        syncInspectorZoomFields(isLayer, latestZoom);
      };

      const onUp = async () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        if (!changed) return;
        try {
          if (isLayer) {
            const nextLayers = (panel.imageLayers || []).map((l) =>
              l.id === layerId ? { ...l, zoom: latestZoom } : l
            );
            await apiRequest('PATCH', `/api/panels/${encodeURIComponent(panelId)}`, {
              imageLayers: nextLayers,
            });
          } else {
            await apiRequest('PATCH', `/api/panels/${encodeURIComponent(panelId)}`, {
              imageZoom: latestZoom,
            });
            actions.selectBaseArtwork(panelId, false);
          }
          await actions.refreshWorkspace(activePage?.id);
        } catch (err) {
          showToast(err.message, 'error');
        }
      };

      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });
  });

  // Panel selection + drag (Move media/layer in `move` mode, Move panel in `resize` mode)
  container.querySelectorAll('[data-panel-id]').forEach((el) => {
    const panelId = el.dataset.panelId;
    el.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      if (
        e.target.dataset.resizePanel ||
        e.target.dataset.vertexPanel ||
        e.target.dataset.curvePanel ||
        e.target.dataset.cornerPanel ||
        e.target.dataset.scaleCorner ||
        e.target.closest('.layer-transform-box') ||
        e.target.closest('.layer-transform-controls') ||
        e.target.closest('.panel-floating-bar')
      ) {
        return;
      }
      e.stopPropagation();
      const panel = pagePanels.find((p) => p.id === panelId);
      if (!panel) return;
      const selectionChanged = selectedPanel?.id !== panelId;

      if (boardMode === 'move') {
        const surface = el.querySelector(`[data-panel-surface="${CSS.escape(panelId)}"]`);
        const hit = surface ? pickPanelArtworkAtPoint(surface, e.clientX, e.clientY, panel) : null;

        if (hit && hit.type === 'layer') {
          const layer = hit.layer;
          const layerId = layer.id;
          const layerChanged = state.selectedLayerId !== layerId;
          actions.selectPanel(panelId, false);
          actions.selectLayer(layerId, false);

          const startX = e.clientX;
          const startY = e.clientY;
          const origLayerOffX = layer.offsetX || 0;
          const origLayerOffY = layer.offsetY || 0;
          const { surfW, surfH } = getPanelSurfaceDims(panel, contentW, contentH);
          const surfRect = surface.getBoundingClientRect();
          const url = layer.mediaPath ? resolveMediaUrl(layer.mediaPath) : '';
          const label = layer.mediaTitle || (layer.mediaPath || '').split('/').pop() || 'Couche';
          let latestLayerOffX = origLayerOffX;
          let latestLayerOffY = origLayerOffY;
          let layerMoved = false;

          const onLayerMove = (me) => {
            if (Math.abs(me.clientX - startX) > 3 || Math.abs(me.clientY - startY) > 3) {
              layerMoved = true;
            }
            const nextOff = computeDragOffsetPct(
              origLayerOffX,
              origLayerOffY,
              me.clientX - startX,
              me.clientY - startY,
              surfRect.width,
              surfRect.height
            );
            latestLayerOffX = nextOff.offsetX;
            latestLayerOffY = nextOff.offsetY;
            const liveModel = {
              fit: layer.fit === 'cover' ? 'cover' : 'contain',
              zoom: layer.zoom ?? 1,
              offsetX: latestLayerOffX,
              offsetY: latestLayerOffY,
            };
            applyArtworkBoxToEl(hit.imgEl, url, surfW, surfH, liveModel);
            syncTransformBoxDom(el, panel, contentW, contentH, hit.imgEl, url, liveModel, label);
          };

          const onLayerUp = async () => {
            window.removeEventListener('mousemove', onLayerMove);
            window.removeEventListener('mouseup', onLayerUp);
            if (layerMoved) {
              const nextLayers = (panel.imageLayers || []).map((l) =>
                l.id === layerId
                  ? { ...l, offsetX: latestLayerOffX, offsetY: latestLayerOffY }
                  : l
              );
              try {
                await apiRequest('PATCH', `/api/panels/${encodeURIComponent(panelId)}`, {
                  imageLayers: nextLayers,
                });
                await actions.refreshWorkspace(activePage?.id);
              } catch (err) {
                showToast(err.message, 'error');
              }
            } else if (selectionChanged || layerChanged) {
              actions.selectLayer(layerId);
            }
          };

          window.addEventListener('mousemove', onLayerMove);
          window.addEventListener('mouseup', onLayerUp);
          return;
        }

        if (!panel.mediaId) {
          const startX = e.clientX;
          const startY = e.clientY;
          const hadLayerSelection = Boolean(state.selectedLayerId);
          const onUp = (ue) => {
            window.removeEventListener('mouseup', onUp);
            if (Math.hypot(ue.clientX - startX, ue.clientY - startY) > 5) {
              showToast('Aucun média assigné à cette case.');
            } else if (selectionChanged || hadLayerSelection) {
              actions.selectPanel(panelId);
            }
          };
          window.addEventListener('mouseup', onUp);
          return;
        }

        if (panel.mediaAnchor && panel.mediaAnchor !== 'free') {
          const startX = e.clientX;
          const startY = e.clientY;
          const hadBaseNotSelected =
            state.selectedArtworkTarget !== 'base' || Boolean(state.selectedLayerId);
          const onUp = (ue) => {
            window.removeEventListener('mouseup', onUp);
            if (Math.hypot(ue.clientX - startX, ue.clientY - startY) > 5) {
              showToast('Position du média fixée (clic droit pour libérer).');
            } else if (selectionChanged || hadBaseNotSelected) {
              actions.selectBaseArtwork(panelId);
            }
          };
          window.addEventListener('mouseup', onUp);
          return;
        }

        const startX = e.clientX;
        const startY = e.clientY;
        const origOffX = panel.imageOffsetX || 0;
        const origOffY = panel.imageOffsetY || 0;
        const imgEl = surface?.querySelector('.board-panel-media');
        const { surfW, surfH } = getPanelSurfaceDims(panel, contentW, contentH);
        const surfRect = surface.getBoundingClientRect();
        const url = panel.mediaPath ? resolveMediaUrl(panel.mediaPath) : '';
        const hadBaseNotSelected =
          state.selectedArtworkTarget !== 'base' || Boolean(state.selectedLayerId);
        let latestOffX = origOffX;
        let latestOffY = origOffY;
        let moved = false;

        const onMove = (me) => {
          if (Math.abs(me.clientX - startX) > 3 || Math.abs(me.clientY - startY) > 3) moved = true;
          const nextOff = computeDragOffsetPct(
            origOffX,
            origOffY,
            me.clientX - startX,
            me.clientY - startY,
            surfRect.width,
            surfRect.height
          );
          latestOffX = nextOff.offsetX;
          latestOffY = nextOff.offsetY;
          const liveModel = {
            fit: panel.imageFit === 'contain' ? 'contain' : 'cover',
            zoom: panel.imageZoom ?? 1,
            offsetX: latestOffX,
            offsetY: latestOffY,
          };
          applyArtworkBoxToEl(imgEl, url, surfW, surfH, liveModel);
          if (selectedPanel?.id === panelId && !state.selectedLayerId) {
            syncTransformBoxDom(el, panel, contentW, contentH, imgEl, url, liveModel, 'Fond');
          }
        };

        const onUp = async () => {
          window.removeEventListener('mousemove', onMove);
          window.removeEventListener('mouseup', onUp);
          if (moved) {
            await apiRequest('PATCH', `/api/panels/${encodeURIComponent(panelId)}`, {
              imageOffsetX: latestOffX,
              imageOffsetY: latestOffY,
            });
            actions.selectBaseArtwork(panelId, false);
            await actions.refreshWorkspace(activePage?.id);
          } else if (selectionChanged || hadBaseNotSelected) {
            actions.selectBaseArtwork(panelId);
          }
        };

        window.addEventListener('mousemove', onMove);
        window.addEventListener('mouseup', onUp);
        return;
      }

      // Default `resize` mode: drag panel box (+ carry position-locked bubbles)
      const startX = e.clientX;
      const startY = e.clientY;
      const origX = panel.x;
      const origY = panel.y;
      let latestX = origX;
      let latestY = origY;
      let moved = false;

      const onMove = (me) => {
        const dxPct = ((me.clientX - startX) / contentW) * 100;
        const dyPct = ((me.clientY - startY) / contentH) * 100;
        if (Math.abs(dxPct) > 0.3 || Math.abs(dyPct) > 0.3) moved = true;
        const rawX = Math.max(0, Math.min(100 - panel.w, Math.round((origX + dxPct) * 10) / 10));
        const rawY = Math.max(0, Math.min(100 - panel.h, Math.round((origY + dyPct) * 10) / 10));
        const snapped = computePanelSnap(
          pagePanels,
          panelId,
          { x: rawX, y: rawY, w: panel.w, h: panel.h },
          { mode: 'move', disabled: Boolean(me.altKey) }
        );
        latestX = snapped.rect.x;
        latestY = snapped.rect.y;
        renderSnapGuides(contentFrame, snapped.guides);
        el.style.left = `${latestX}%`;
        el.style.top = `${latestY}%`;
        if (!fixedGap) return;
        // Aperçu live : recalage des coordonnées voisines + re-dérivation des
        // formes (conversions excroissance) contre la position en cours.
        const liveMove = [{ id: panelId, patch: { x: latestX, y: latestY } }];
        const liveBase = patchPanelsLocally(pagePanels, liveMove);
        const posUpdates = withCanonicalRealignment(liveBase, liveMove, panelId, gapPct);
        const livePatched = patchPanelsLocally(liveBase, posUpdates);
        const shapeUpdates = computeMoveShapeRefresh(livePatched, panelId, {
          fixedGap,
          gapPct,
          pageWidth: contentW,
          pageHeight: contentH,
        });
        for (const u of mergePanelUpdates(posUpdates, shapeUpdates)) {
          applyLiveSiblingUpdate(container, livePatched, u, contentW, contentH);
        }
      };

      const onUp = async () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        clearSnapGuides(contentFrame);
        if (moved) {
          const dx = Math.round((latestX - origX) * 10) / 10;
          const dy = Math.round((latestY - origY) * 10) / 10;
          // Déplacement libre : la case déplacée est ancrée, le recalage
          // repousse uniquement les cases trop proches ou chevauchantes, et
          // les cases déformées voisines suivent la nouvelle position.
          const liveMove = [{ id: panelId, patch: { x: latestX, y: latestY } }];
          const liveBase = patchPanelsLocally(pagePanels, liveMove);
          const posUpdates = withCanonicalRealignment(liveBase, liveMove, panelId, gapPct);
          const livePatched = patchPanelsLocally(liveBase, posUpdates);
          const shapeUpdates = computeMoveShapeRefresh(livePatched, panelId, {
            fixedGap,
            gapPct,
            pageWidth: contentW,
            pageHeight: contentH,
          });
          await apiRequest('PATCH', `/api/pages/${encodeURIComponent(activePage.id)}/panels/batch`, {
            updates: mergePanelUpdates(posUpdates, shapeUpdates),
          });
          // Move locked bubbles attached to this panel
          const lockedBubbles = pageBubbles.filter((b) => b.panelId === panelId && b.positionLocked);
          for (const b of lockedBubbles) {
            await apiRequest('PATCH', `/api/bubbles/${encodeURIComponent(b.id)}`, {
              x: Math.max(-b.w + 6, Math.min(94, Math.round((b.x + dx) * 10) / 10)),
              y: Math.max(-b.h + 3, Math.min(97, Math.round((b.y + dy) * 10) / 10)),
              tailX: Math.max(-10, Math.min(110, Math.round((b.tailX + dx) * 10) / 10)),
              tailY: Math.max(-10, Math.min(110, Math.round((b.tailY + dy) * 10) / 10)),
            });
          }
          actions.selectPanel(panelId, false);
          await actions.refreshWorkspace(activePage?.id);
        } else if (selectionChanged) {
          actions.selectPanel(panelId);
        }
      };

      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });
  });

  // 8-handle panel resizing + Fixed-Gap adjacent adaptation
  container.querySelectorAll('[data-resize-panel]').forEach((handle) => {
    handle.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      const panelId = handle.dataset.resizePanel;
      const dir = handle.dataset.resizeDir || 'se';
      const panel = pagePanels.find((p) => p.id === panelId);
      const panelEl = container.querySelector(`[data-panel-id="${panelId}"]`);
      if (!panel || !panelEl) return;

      const startX = e.clientX;
      const startY = e.clientY;
      const origRect = { x: panel.x, y: panel.y, w: panel.w, h: panel.h };
      let latestRect = { ...origRect };
      let latestAdjacents = [];
      const touchedIds = new Set();

      const onMove = (me) => {
        const dx = ((me.clientX - startX) / contentW) * 100;
        const dy = ((me.clientY - startY) / contentH) * 100;

        let nx = origRect.x;
        let ny = origRect.y;
        let nw = origRect.w;
        let nh = origRect.h;

        if (dir.includes('e')) {
          nw = Math.max(8, Math.min(100 - origRect.x, origRect.w + dx));
        }
        if (dir.includes('s')) {
          nh = Math.max(8, Math.min(100 - origRect.y, origRect.h + dy));
        }
        if (dir.includes('w')) {
          const right = origRect.x + origRect.w;
          nx = Math.max(0, Math.min(right - 8, origRect.x + dx));
          nw = right - nx;
        }
        if (dir.includes('n')) {
          const bottom = origRect.y + origRect.h;
          ny = Math.max(0, Math.min(bottom - 8, origRect.y + dy));
          nh = bottom - ny;
        }

        const rawRect = {
          x: Math.round(nx * 10) / 10,
          y: Math.round(ny * 10) / 10,
          w: Math.round(nw * 10) / 10,
          h: Math.round(nh * 10) / 10,
        };
        const snapped = computePanelSnap(pagePanels, panelId, rawRect, {
          mode: 'resize',
          dir,
          disabled: Boolean(me.altKey),
        });
        latestRect = snapped.rect;
        renderSnapGuides(contentFrame, snapped.guides);

        panelEl.style.left = `${latestRect.x}%`;
        panelEl.style.top = `${latestRect.y}%`;
        panelEl.style.width = `${latestRect.w}%`;
        panelEl.style.height = `${latestRect.h}%`;

        latestAdjacents = computeAdjacentPanelsOnResize(pagePanels, panelId, origRect, latestRect, {
          fixedGap,
          gapPct,
        });
        const adjMap = new Map(latestAdjacents.map((item) => [item.id, item.patch]));
        for (const id of adjMap.keys()) touchedIds.add(id);

        for (const id of touchedIds) {
          const adjEl = container.querySelector(`[data-panel-id="${id}"]`);
          const base = pagePanels.find((p) => p.id === id);
          if (!adjEl || !base) continue;
          const coords = adjMap.get(id) || base;
          adjEl.style.left = `${coords.x}%`;
          adjEl.style.top = `${coords.y}%`;
          adjEl.style.width = `${coords.w}%`;
          adjEl.style.height = `${coords.h}%`;
        }
      };

      const onUp = async () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        clearSnapGuides(contentFrame);
        // Recalage complet : au-delà des adjacentes immédiates, toute ligne de
        // gouttière dérivée (écart dérivé ou chevauchement) est remise à
        // l'écart canonique avant la sauvegarde, et les cases déformées
        // voisines redérivent leurs formes contre le nouveau rectangle.
        const posUpdates = withCanonicalRealignment(
          pagePanels,
          [{ id: panelId, patch: latestRect }, ...latestAdjacents],
          panelId,
          gapPct
        );
        const patched = patchPanelsLocally(pagePanels, posUpdates);
        const shapeUpdates = computeMoveShapeRefresh(patched, panelId, {
          fixedGap,
          gapPct,
          pageWidth: contentW,
          pageHeight: contentH,
        });
        const updates = mergePanelUpdates(posUpdates, shapeUpdates);
        await apiRequest('PATCH', `/api/pages/${encodeURIComponent(activePage.id)}/panels/batch`, {
          updates,
        });
        await actions.refreshWorkspace(activePage?.id);
      };

      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });
  });

  // Oblique Vertex Handles (drag corners to tilt/skew borders + adapt oblique sibling)
  container.querySelectorAll('[data-vertex-panel]').forEach((handle) => {
    handle.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      const panelId = handle.dataset.vertexPanel;
      const idx = Number(handle.dataset.vertexIdx);
      const panel = pagePanels.find((p) => p.id === panelId);
      if (!panel) return;

      const origVerts = parsePolygonVertices(panel.clipPolygon);
      const curves = parseEdgeCurves(panel.edgeCurves, origVerts.length);
      let latestVerts = origVerts.map((v) => [...v]);
      let latestSibUpdates = [];

      const startX = e.clientX;
      const startY = e.clientY;
      const panelPxW = Math.max(24, (panel.w / 100) * contentW);
      const panelPxH = Math.max(24, (panel.h / 100) * contentH);

      const onMove = (me) => {
        const dxLocal = ((me.clientX - startX) / panelPxW) * 100;
        const dyLocal = ((me.clientY - startY) / panelPxH) * 100;
        latestVerts = origVerts.map((v) => [...v]);
        latestVerts[idx] = [
          Math.max(0, Math.min(100, Math.round((origVerts[idx][0] + dxLocal) * 10) / 10)),
          Math.max(0, Math.min(100, Math.round((origVerts[idx][1] + dyLocal) * 10) / 10)),
        ];
        latestVerts = snapVertexAngleTo45(latestVerts, idx, 4);
        handle.style.left = `${latestVerts[idx][0]}%`;
        handle.style.top = `${latestVerts[idx][1]}%`;
        updateLiveShapeInDom(container, panel, latestVerts, curves, panel.cornerRadii, panel.edgeModes, contentW, contentH);

        latestSibUpdates = computeObliqueSiblingAdaptation(
          pagePanels,
          panelId,
          origVerts,
          latestVerts,
          curves,
          { fixedGap, gapPct }
        );
        for (const u of latestSibUpdates) {
          applyLiveSiblingUpdate(container, pagePanels, u, contentW, contentH);
        }
      };

      const onUp = async () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        const updates = withCanonicalRealignment(
          pagePanels,
          mergePanelUpdates([
            {
              id: panelId,
              patch: {
                clipPolygon: formatPolygonVertices(latestVerts),
              },
            },
          ], latestSibUpdates),
          panelId,
          gapPct
        );
        await apiRequest('PATCH', `/api/pages/${encodeURIComponent(activePage.id)}/panels/batch`, {
          updates,
        });
        await actions.refreshWorkspace(activePage?.id);
      };

      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });
  });

  // Edge Curve Handles (drag mid-edge diamond to curve borders + adapt neighbours).
  // A simple click toggles the edge between straight and curved.
  container.querySelectorAll('[data-curve-panel]').forEach((handle) => {
    const panelId = handle.dataset.curvePanel;
    const idx = Number(handle.dataset.curveIdx);
    handle.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      const panelId = handle.dataset.curvePanel;
      const idx = Number(handle.dataset.curveIdx);
      const panel = pagePanels.find((p) => p.id === panelId);
      if (!panel) return;

      const verts = parsePolygonVertices(panel.clipPolygon);
      const origCurves = parseEdgeCurves(panel.edgeCurves, verts.length);
      const origModes = parseEdgeModes(panel.edgeModes, verts.length);
      const origRadii = parseCornerRadii(panel.cornerRadii);
      const p0 = verts[idx];
      const p1 = verts[(idx + 1) % verts.length];
      const panelPxW = Math.max(24, (panel.w / 100) * contentW);
      const panelPxH = Math.max(24, (panel.h / 100) * contentH);
      const baseGeo = computeEdgeGeometry(p0, p1, origCurves[idx], panelPxW / 100, panelPxH / 100);
      const bulgeScale = (panelPxW / 100 + panelPxH / 100) / 2;

      let latestCurves = [...origCurves];
      let moved = false;
      const startX = e.clientX;
      const startY = e.clientY;

      const onMove = (me) => {
        if (Math.hypot(me.clientX - startX, me.clientY - startY) > 3) moved = true;
        const dxPx = me.clientX - startX;
        const dyPx = me.clientY - startY;
        const deltaCurve = (dxPx * baseGeo.nx + dyPx * baseGeo.ny) / bulgeScale;
        latestCurves = [...origCurves];
        latestCurves[idx] = Math.max(
          -25,
          Math.min(25, Math.round((origCurves[idx] + deltaCurve) * 10) / 10)
        );
        const curGeo = computeEdgeGeometry(p0, p1, latestCurves[idx], panelPxW / 100, panelPxH / 100);
        handle.style.left = `${((curGeo.hx / panelPxW) * 100).toFixed(2)}%`;
        handle.style.top = `${((curGeo.hy / panelPxH) * 100).toFixed(2)}%`;
        updateLiveShapeInDom(
          container,
          panel,
          verts,
          latestCurves,
          origRadii,
          origModes,
          contentW,
          contentH
        );

        const rectSibs = computeRectShapeSiblingAdaptation(
          pagePanels,
          panelId,
          latestCurves,
          origRadii,
          { fixedGap, gapPct, edgeModes: origModes, pageWidth: contentW, pageHeight: contentH }
        );
        const obliqueSibs = panel.clipPolygon
          ? computeObliqueSiblingAdaptation(pagePanels, panelId, verts, verts, latestCurves, {
              fixedGap,
              edgeModes: origModes,
            })
          : [];
        for (const u of mergePanelUpdates(rectSibs, obliqueSibs)) {
          applyLiveSiblingUpdate(container, pagePanels, u, contentW, contentH);
        }
      };

      const onUp = async () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        if (!moved) {
          latestCurves[idx] = Math.abs(latestCurves[idx]) > 0.2 ? 0 : 12;
        }
        const rectSibs = computeRectShapeSiblingAdaptation(
          pagePanels,
          panelId,
          latestCurves,
          origRadii,
          { fixedGap, gapPct, edgeModes: origModes, pageWidth: contentW, pageHeight: contentH }
        );
        const obliqueSibs = panel.clipPolygon
          ? computeObliqueSiblingAdaptation(pagePanels, panelId, verts, verts, latestCurves, {
              fixedGap,
              edgeModes: origModes,
            })
          : [];
        const updates = withCanonicalRealignment(
          pagePanels,
          mergePanelUpdates(
            [
              {
                id: panelId,
                patch: {
                  edgeCurves: JSON.stringify(latestCurves),
                  edgeModes: formatEdgeModes(origModes, verts.length),
                  cornerRadii: formatCornerRadii(origRadii),
                },
              },
            ],
            rectSibs,
            obliqueSibs
          ),
          panelId,
          gapPct
        );
        await apiRequest('PATCH', `/api/pages/${encodeURIComponent(activePage.id)}/panels/batch`, {
          updates,
        });
        await actions.refreshWorkspace(activePage?.id);
      };

      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });

    // Right-click (or double-click): choose between smooth curve ("arrondi")
    // and straight peak ("droit", two straight segments) for this edge. The
    // shared edge keeps the same mode on the neighbouring panel.
    const toggleEdgeMode = async (e) => {
      e.preventDefault();
      e.stopPropagation();
      const panel = pagePanels.find((p) => p.id === panelId);
      if (!panel) return;
      const vertsNow = parsePolygonVertices(panel.clipPolygon);
      const modes = parseEdgeModes(panel.edgeModes, vertsNow.length);
      const curves = parseEdgeCurves(panel.edgeCurves, vertsNow.length);
      const radii = parseCornerRadii(panel.cornerRadii);
      modes[idx] = modes[idx] === 'peak' ? 'curve' : 'peak';
      if (Math.abs(curves[idx]) <= 0.2) curves[idx] = 12;
      const rectSibs = computeRectShapeSiblingAdaptation(pagePanels, panelId, curves, radii, {
        fixedGap,
        gapPct,
        edgeModes: modes,
        pageWidth: contentW,
        pageHeight: contentH,
      });
      const obliqueSibs = panel.clipPolygon
        ? computeObliqueSiblingAdaptation(pagePanels, panelId, vertsNow, vertsNow, curves, {
            fixedGap,
            edgeModes: modes,
          })
        : [];
      const updates = withCanonicalRealignment(
        pagePanels,
        mergePanelUpdates(
          [
            {
              id: panelId,
              patch: {
                edgeCurves: JSON.stringify(curves),
                edgeModes: formatEdgeModes(modes, vertsNow.length),
                cornerRadii: formatCornerRadii(radii),
              },
            },
          ],
          rectSibs,
          obliqueSibs
        ),
        panelId,
        gapPct
      );
      await apiRequest('PATCH', `/api/pages/${encodeURIComponent(activePage.id)}/panels/batch`, {
        updates,
      });
      await actions.refreshWorkspace(activePage?.id);
      showToast(
        modes[idx] === 'peak'
          ? `Bord ${idx + 1} : droit (pointe en deux segments).`
          : `Bord ${idx + 1} : courbe arrondie.`,
        'success'
      );
    };
    handle.addEventListener('contextmenu', toggleEdgeMode);
    handle.addEventListener('dblclick', toggleEdgeMode);
  });

  // Corner Handles: drag outward to round "en avant" (the panel bounding rect
  // grows so the arc can bulge), drag inward to round "en arrière" (the corner
  // is cut inside the panel). A simple click toggles square <-> rounded.
  const CORNER_DIRS = [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ];
  container.querySelectorAll('[data-corner-panel]').forEach((handle) => {
    handle.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      const panelId = handle.dataset.cornerPanel;
      const idx = Number(handle.dataset.cornerIdx);
      const panel = pagePanels.find((p) => p.id === panelId);
      const panelEl = container.querySelector(`[data-panel-id="${panelId}"]`);
      if (!panel || !panelEl || panel.clipPolygon) return;

      const origRect = { x: panel.x, y: panel.y, w: panel.w, h: panel.h };
      const origRadii = parseCornerRadii(panel.cornerRadii);
      const baseRect = resolveCornerShapeRect(origRect, origRadii);
      const startRadius = origRadii[idx];
      const dir = CORNER_DIRS[idx] || [1, 1];
      const startX = e.clientX;
      const startY = e.clientY;
      const panelPxW = Math.max(24, (panel.w / 100) * contentW);
      const panelPxH = Math.max(24, (panel.h / 100) * contentH);
      let latestRect = { ...origRect };
      let latestRadii = [...origRadii];
      let moved = false;

      const rectForRadii = (radii) => applyCornerShapeRect(baseRect, radii);

      const applyCornerShape = (radii, rect) => {
        panelEl.style.left = `${rect.x}%`;
        panelEl.style.top = `${rect.y}%`;
        panelEl.style.width = `${rect.w}%`;
        panelEl.style.height = `${rect.h}%`;
        updateLiveShapeInDom(container, panel, null, null, radii, null, contentW, contentH);
        const adjacents = computeAdjacentPanelsOnResize(pagePanels, panelId, origRect, rect, {
          fixedGap,
          gapPct,
        });
        for (const u of adjacents) applyLiveSiblingUpdate(container, pagePanels, u, contentW, contentH);
        const shapeSibs = computeRectShapeSiblingAdaptation(
          pagePanels,
          panelId,
          [0, 0, 0, 0],
          radii,
          { fixedGap, gapPct, mirrorEdges: false, pageWidth: contentW, pageHeight: contentH }
        );
        for (const u of shapeSibs) applyLiveSiblingUpdate(container, pagePanels, u, contentW, contentH);
        return { adjacents, shapeSibs };
      };

      const onMove = (me) => {
        if (Math.hypot(me.clientX - startX, me.clientY - startY) > 3) moved = true;
        const dxLocal = ((me.clientX - startX) / panelPxW) * 100;
        const dyLocal = ((me.clientY - startY) / panelPxH) * 100;
        const outward = (dxLocal * dir[0] + dyLocal * dir[1]) / 2;
        // Outward drag -> negative radius (forward/expanding). Inward -> positive.
        const signed = Math.max(-30, Math.min(30, startRadius - outward));
        latestRadii = [...origRadii];
        latestRadii[idx] = Math.round(signed * 10) / 10;
        latestRect = rectForRadii(latestRadii);
        applyCornerShape(latestRadii, latestRect);
      };

      const onUp = async () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);

        if (!moved) {
          latestRadii = [...origRadii];
          latestRadii[idx] = Math.abs(startRadius) > 0.2 ? 0 : 10;
          latestRect = rectForRadii(latestRadii);
        }

        const adjacents = computeAdjacentPanelsOnResize(pagePanels, panelId, origRect, latestRect, {
          fixedGap,
          gapPct,
        });
        const shapeSibs = computeRectShapeSiblingAdaptation(
          pagePanels,
          panelId,
          [0, 0, 0, 0],
          latestRadii,
          { fixedGap, gapPct, mirrorEdges: false, pageWidth: contentW, pageHeight: contentH }
        );
        const updates = withCanonicalRealignment(
          pagePanels,
          mergePanelUpdates(
            [
              {
                id: panelId,
                patch: {
                  ...latestRect,
                  cornerRadii: formatCornerRadii(latestRadii),
                },
              },
            ],
            adjacents,
            shapeSibs
          ),
          panelId,
          gapPct
        );
        await apiRequest('PATCH', `/api/pages/${encodeURIComponent(activePage.id)}/panels/batch`, {
          updates,
        });
        await actions.refreshWorkspace(activePage?.id);
      };

      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });
  });

  // Floating bar actions on selected panel
  if (selectedPanel) {
    container.querySelectorAll('[data-split-panel]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        try {
          const res = await apiRequest(
            'POST',
            `/api/panels/${encodeURIComponent(selectedPanel.id)}/split`,
            { mode: btn.dataset.splitPanel }
          );
          actions.selectPanel(res.panel.id, false);
          await actions.refreshWorkspace(activePage?.id);
          showToast('Case scindée.', 'success');
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });

    container.querySelector('[data-inspect-panel]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      actions.toggleDock('chat', true);
      actions.setRightTab('inspector');
    });

    container.querySelector('[data-quick-delete-panel]')?.addEventListener('click', async (e) => {
      e.stopPropagation();
      await apiRequest('DELETE', `/api/panels/${encodeURIComponent(selectedPanel.id)}`);
      actions.clearSelection();
      await actions.refreshWorkspace(activePage?.id);
    });
  }

  // Bubble selection, move (with drop-assignment to panel), resize, tail drag, and right-click context menu
  container.querySelectorAll('[data-bubble-id]').forEach((el) => {
    const bubbleId = el.dataset.bubbleId;

    el.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const bubble = pageBubbles.find((b) => b.id === bubbleId);
      if (!bubble) return;
      actions.selectBubble(bubbleId, false);

      openContextMenu(e.clientX, e.clientY, 'Bulle / Dialogue', [
        {
          label: bubble.positionLocked ? '✓ Position fixée (cliquer pour libérer)' : 'Fixer la position',
          onSelect: async () => {
            await apiRequest('PATCH', `/api/bubbles/${encodeURIComponent(bubbleId)}`, {
              positionLocked: !bubble.positionLocked,
            });
            await actions.refreshWorkspace(activePage?.id);
            showToast(bubble.positionLocked ? 'Position de la bulle libérée.' : 'Position de la bulle fixée.');
          },
        },
        { separator: true },
        {
          label: `${bubble.tailStyle !== 'curved' ? '✓ ' : ''}Pointeur fixe (droit)`,
          onSelect: async () => {
            await apiRequest('PATCH', `/api/bubbles/${encodeURIComponent(bubbleId)}`, {
              tailStyle: 'straight',
            });
            await actions.refreshWorkspace(activePage?.id);
          },
        },
        {
          label: `${bubble.tailStyle === 'curved' ? '✓ ' : ''}Pointeur courbe`,
          onSelect: async () => {
            await apiRequest('PATCH', `/api/bubbles/${encodeURIComponent(bubbleId)}`, {
              tailStyle: 'curved',
            });
            await actions.refreshWorkspace(activePage?.id);
          },
        },
        { separator: true },
        {
          label: 'Inspecter la bulle',
          onSelect: () => {
            actions.selectBubble(bubbleId, false);
            actions.toggleDock('chat', true);
            actions.setRightTab('inspector');
          },
        },
        {
          label: 'Supprimer la bulle',
          danger: true,
          onSelect: async () => {
            await apiRequest('DELETE', `/api/bubbles/${encodeURIComponent(bubbleId)}`);
            actions.clearSelection();
            await actions.refreshWorkspace(activePage?.id);
          },
        },
      ]);
    });

    el.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      if (e.target.dataset.resizeBubble) return;
      e.stopPropagation();
      const bubble = pageBubbles.find((b) => b.id === bubbleId);
      if (!bubble) return;
      const selectionChanged = selectedBubble?.id !== bubbleId;

      if (bubble.positionLocked) {
        const startX = e.clientX;
        const startY = e.clientY;
        const onUp = (ue) => {
          window.removeEventListener('mouseup', onUp);
          if (Math.hypot(ue.clientX - startX, ue.clientY - startY) > 5) {
            showToast('Position de la bulle fixée (clic droit pour libérer).');
          } else if (selectionChanged) {
            actions.selectBubble(bubbleId);
          }
        };
        window.addEventListener('mouseup', onUp);
        return;
      }

      const startX = e.clientX;
      const startY = e.clientY;
      const origX = bubble.x;
      const origY = bubble.y;
      let latestX = origX;
      let latestY = origY;
      let moved = false;

      const onMove = (me) => {
        const dx = ((me.clientX - startX) / contentW) * 100;
        const dy = ((me.clientY - startY) / contentH) * 100;
        if (Math.abs(dx) > 0.3 || Math.abs(dy) > 0.3) moved = true;
        // Les bulles ne sont pas rognées : elles peuvent déborder hors de leur case
        // (et même hors planche), tant qu'une partie reste visible.
        latestX = Math.max(-bubble.w + 6, Math.min(94, Math.round((origX + dx) * 10) / 10));
        latestY = Math.max(-bubble.h + 3, Math.min(97, Math.round((origY + dy) * 10) / 10));
        el.style.left = `${latestX}%`;
        el.style.top = `${latestY}%`;
      };

      const onUp = async () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        if (moved) {
          const hitPanel = findPanelAtPoint(
            latestX + bubble.w / 2,
            latestY + bubble.h / 2,
            pagePanels
          );
          await apiRequest('PATCH', `/api/bubbles/${encodeURIComponent(bubbleId)}`, {
            x: latestX,
            y: latestY,
            panelId: hitPanel?.id || null,
          });
          actions.selectBubble(bubbleId, false);
          await actions.refreshWorkspace(activePage?.id);
          if (hitPanel && hitPanel.id !== bubble.panelId) {
            showToast(`Bulle assignée à la case ${hitPanel.sortOrder}.`, 'success');
          }
        } else if (selectionChanged) {
          actions.selectBubble(bubbleId);
        }
      };

      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });
  });

  container.querySelectorAll('[data-resize-bubble]').forEach((handle) => {
    handle.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      const bubbleId = handle.dataset.resizeBubble;
      const bubble = pageBubbles.find((b) => b.id === bubbleId);
      const bEl = container.querySelector(`[data-bubble-id="${bubbleId}"]`);
      if (!bubble || !bEl) return;

      const startX = e.clientX;
      const startY = e.clientY;
      let latestW = bubble.w;
      let latestH = bubble.h;

      const onMove = (me) => {
        const dw = ((me.clientX - startX) / contentW) * 100;
        const dh = ((me.clientY - startY) / contentH) * 100;
        latestW = Math.max(10, Math.min(120, Math.round((bubble.w + dw) * 10) / 10));
        latestH = Math.max(5, Math.min(120, Math.round((bubble.h + dh) * 10) / 10));
        bEl.style.width = `${latestW}%`;
        bEl.style.height = `${latestH}%`;
      };

      const onUp = async () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        await apiRequest('PATCH', `/api/bubbles/${encodeURIComponent(bubbleId)}`, {
          w: latestW,
          h: latestH,
        });
        await actions.refreshWorkspace(activePage?.id);
      };

      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });
  });

  container.querySelectorAll('[data-tail-bubble]').forEach((handle) => {
    handle.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      const bubbleId = handle.dataset.tailBubble;
      const bubble = pageBubbles.find((b) => b.id === bubbleId);
      if (!bubble) return;

      const startX = e.clientX;
      const startY = e.clientY;
      let latestTX = bubble.tailX;
      let latestTY = bubble.tailY;

      const onMove = (me) => {
        const dx = ((me.clientX - startX) / contentW) * 100;
        const dy = ((me.clientY - startY) / contentH) * 100;
        latestTX = Math.max(0, Math.min(100, Math.round((bubble.tailX + dx) * 10) / 10));
        latestTY = Math.max(0, Math.min(100, Math.round((bubble.tailY + dy) * 10) / 10));
        handle.style.left = `${latestTX}%`;
        handle.style.top = `${latestTY}%`;
      };

      const onUp = async () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        await apiRequest('PATCH', `/api/bubbles/${encodeURIComponent(bubbleId)}`, {
          tailX: latestTX,
          tailY: latestTY,
        });
        await actions.refreshWorkspace(activePage?.id);
      };

      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });
  });

  // Right Dock: Chat Co-Creation IA
  const chatFeed = container.querySelector('#chat-feed');
  if (chatFeed) {
    chatFeed.scrollTop = chatFeed.scrollHeight;
  }

  container.querySelector('#btn-chat-open-settings')?.addEventListener('click', openAiSettingsModal);

  container.querySelector('#btn-chat-clear-context')?.addEventListener('click', () => {
    actions.clearChatContextMedia();
  });

  container.querySelector('#chk-chat-i2i')?.addEventListener('change', (e) => {
    actions.setChatPreferI2i?.(e.target.checked);
  });

  container.querySelector('#btn-chat-clear')?.addEventListener('click', async () => {
    await apiRequest('DELETE', `/api/projects/${encodeURIComponent(ws.project.id)}/chat`);
    await actions.refreshWorkspace(activePage?.id);
  });

  container.querySelectorAll('[data-apply-var-media]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const mediaId = btn.dataset.applyVarMedia;
      const msgPanelId = btn.dataset.applyVarPanel;
      const target =
        selectedPanel || pagePanels.find((p) => p.id === msgPanelId) || pagePanels[0];
      if (!target || !mediaId) {
        showToast('Sélectionnez une case sur la planche.');
        return;
      }
      await apiRequest('PATCH', `/api/panels/${encodeURIComponent(target.id)}`, { mediaId });
      actions.selectPanel(target.id, false);
      await actions.refreshWorkspace(activePage?.id);
      showToast(`Variation appliquée à la case ${target.sortOrder}.`, 'success');
    });
  });

  const chatInputEl = container.querySelector('#chat-prompt-input');
  chatInputEl?.addEventListener('input', () => {
    if (!chatBusy) {
      chatDraftText = chatInputEl.value;
    }
  });

  const submitUnifiedChat = async () => {
    if (chatBusy) return;
    const inputEl = container.querySelector('#chat-prompt-input');
    const message = inputEl?.value.trim() || '';
    if (!message) {
      showToast('Écrivez un message avant d’envoyer.', 'error');
      return;
    }

    const slashCmd = parseChatSlashCommand(message);
    if (slashCmd && !slashCmd.prompt) {
      showToast(`Indiquez votre texte après /${slashCmd.command}.`, 'error');
      return;
    }

    const target = selectedPanel || pagePanels[0] || null;
    const activePageNumber = activePage?.pageNumber || ws.pages[0]?.pageNumber || 1;
    const activeContextMediaId = state.chatContextMediaId || null;
    const preferImg2Img = Boolean(activeContextMediaId && state.chatPreferI2i);

    chatDraftText = '';
    chatBusy = true;
    chatPendingUserText = message;
    chatBusyStatus = slashCmd
      ? slashCmd.command === 'edit'
        ? 'Édition directe via Qwen 2.1…'
        : 'Génération directe via Qwen 2.1…'
      : 'Réflexion en cours…';

    // Verrouiller et griser la chatbox immédiatement (avant l'appel réseau refreshWorkspace) pour éviter tout double-envoi/spam.
    const composerEl = container.querySelector('.chat-composer');
    const sendBtnEl = container.querySelector('#btn-chat-send');
    const clearCtxEl = container.querySelector('#btn-chat-clear-context');
    const i2iChkEl = container.querySelector('#chk-chat-i2i');
    const clearBtnEl = container.querySelector('#btn-chat-clear');
    if (composerEl) {
      composerEl.classList.add('is-busy');
      composerEl.setAttribute('aria-busy', 'true');
    }
    if (inputEl) {
      inputEl.value = '';
      inputEl.disabled = true;
    }
    if (sendBtnEl) {
      sendBtnEl.disabled = true;
      sendBtnEl.textContent = 'Envoi en cours…';
    }
    if (clearCtxEl) clearCtxEl.disabled = true;
    if (i2iChkEl) i2iChkEl.disabled = true;
    if (clearBtnEl) clearBtnEl.disabled = true;

    await actions.refreshWorkspace(activePage?.id);

    try {
      const pageSnapshots = {};
      if (!slashCmd && activePage) {
        try {
          const activeSnap = await renderWorkspacePageSnapshot(ws, activePage.pageNumber);
          if (activeSnap) pageSnapshots[String(activePage.pageNumber)] = activeSnap;
        } catch {
          // Non-fatal: continue with metadata if snapshot rendering fails.
        }
      }

      let response = await apiRequest('POST', '/api/ai/llm/chat', {
        projectId: ws.project.id,
        message,
        activePageNumber,
        selectedPanelId: target?.id || null,
        contextMediaId: activeContextMediaId,
        preferImg2Img,
        pageSnapshots,
      });

      let continuationHops = 0;
      while (response?.status === 'needs_page_renders' && continuationHops < 4) {
        continuationHops += 1;
        const requested = Array.isArray(response.requestedPages) ? response.requestedPages : [];
        chatBusyStatus =
          requested.length > 0
            ? `Inspection de la planche ${requested.join(', ')}…`
            : 'Inspection de la planche…';
        const statusEl = document.querySelector('#chat-pending-status');
        if (statusEl) statusEl.textContent = chatBusyStatus;

        const nextSnapshots = { ...pageSnapshots };
        for (const pageNum of requested) {
          if (nextSnapshots[String(pageNum)]) continue;
          try {
            const snap = await renderWorkspacePageSnapshot(ws, pageNum);
            if (snap) nextSnapshots[String(pageNum)] = snap;
          } catch {
            // Continue gracefully if a requested page fails to render.
          }
        }

        response = await apiRequest('POST', '/api/ai/llm/chat', {
          projectId: ws.project.id,
          activePageNumber,
          selectedPanelId: target?.id || null,
          contextMediaId: activeContextMediaId,
          preferImg2Img,
          pageSnapshots: nextSnapshots,
          resumeState: response.resumeState,
        });
      }

      const generatedCount = Array.isArray(response?.variations) ? response.variations.length : 0;
      if (generatedCount > 0) {
        showToast(
          generatedCount > 1
            ? `${generatedCount} illustrations générées et appliquées.`
            : 'Illustration générée et appliquée à la case.',
          'success'
        );
      }
    } catch (err) {
      await apiRequest('POST', `/api/projects/${encodeURIComponent(ws.project.id)}/chat`, {
        role: 'assistant',
        text: `Assistant IA indisponible ou erreur (${err.message}). Vérifiez vos Paramètres IA.`,
        panelId: target?.id || null,
      }).catch(() => {});
    } finally {
      chatBusy = false;
      chatPendingUserText = '';
      chatBusyStatus = 'Réflexion en cours…';
      await actions.refreshWorkspace(activePage?.id);
    }
  };

  container.querySelector('#btn-chat-send')?.addEventListener('click', submitUnifiedChat);
  chatInputEl?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      submitUnifiedChat();
    }
  });

  // Inspector bindings
  container.querySelector('#btn-clear-selection')?.addEventListener('click', actions.clearSelection);

  container.querySelector('#btn-board-add-chapter')?.addEventListener('click', async () => {
    const num = ws.chapters.length + 1;
    try {
      await apiRequest('POST', `/api/projects/${encodeURIComponent(ws.project.id)}/chapters`, {
        title: ws.project.format === 'webtoon' ? `Épisode ${num}` : `Chapitre ${num}`,
      });
      await actions.refreshWorkspace(activePage?.id);
      showToast('Chapitre ajouté.', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  container.querySelector('#sel-reading-dir')?.addEventListener('change', async (e) => {
    await apiRequest('PATCH', `/api/projects/${encodeURIComponent(ws.project.id)}`, {
      readingDirection: e.target.value,
    });
    await actions.refreshWorkspace(activePage?.id);
  });

  if (selectedPanel) {
    container.querySelectorAll('[data-pnl-num]').forEach((input) => {
      input.addEventListener('change', async () => {
        const field = input.dataset.pnlNum;
        const value = Number(input.value);
        const origRect = {
          x: selectedPanel.x,
          y: selectedPanel.y,
          w: selectedPanel.w,
          h: selectedPanel.h,
        };
        const newRect = { ...origRect, [field]: value };
        // Champs Inspecteur : même adaptation que les poignées + recalage
        // complet + re-dérivation des formes déformées voisines.
        const adjacents = computeAdjacentPanelsOnResize(
          pagePanels,
          selectedPanel.id,
          origRect,
          newRect,
          { fixedGap, gapPct }
        );
        const posUpdates = withCanonicalRealignment(
          pagePanels,
          [{ id: selectedPanel.id, patch: newRect }, ...adjacents],
          selectedPanel.id,
          gapPct
        );
        const patched = patchPanelsLocally(pagePanels, posUpdates);
        const shapeUpdates = computeMoveShapeRefresh(patched, selectedPanel.id, {
          fixedGap,
          gapPct,
        });
        await apiRequest('PATCH', `/api/pages/${encodeURIComponent(activePage.id)}/panels/batch`, {
          updates: mergePanelUpdates(posUpdates, shapeUpdates),
        });
        await actions.refreshWorkspace(activePage?.id);
      });
    });

    container.querySelector('#pnl-inclination')?.addEventListener('input', (e) => {
      const valueEl = container.querySelector('#pnl-inclination-value');
      if (valueEl) valueEl.textContent = `${snapAngleTo45(Number(e.target.value), 4)}°`;
    });

    container.querySelector('#pnl-inclination')?.addEventListener('change', async (e) => {
      const verts = parsePolygonVertices(selectedPanel.clipPolygon);
      const edgeIdx = findObliqueEdgeIndex(verts);
      if (edgeIdx < 0) return;
      const target = snapAngleTo45(Number(e.target.value), 4);
      const nextVerts = setEdgeInclinationDeg(
        verts.map((v) => [...v]),
        edgeIdx,
        target
      );
      const curves = parseEdgeCurves(selectedPanel.edgeCurves, nextVerts.length);
      const sibUpdates = computeObliqueSiblingAdaptation(
        pagePanels,
        selectedPanel.id,
        verts,
        nextVerts,
        curves,
        { fixedGap, gapPct }
      );
      const updates = mergePanelUpdates(
        [
          {
            id: selectedPanel.id,
            patch: { clipPolygon: formatPolygonVertices(nextVerts) },
          },
        ],
        sibUpdates
      );
      await apiRequest('PATCH', `/api/pages/${encodeURIComponent(activePage.id)}/panels/batch`, {
        updates,
      });
      await actions.refreshWorkspace(activePage?.id);
    });

    container.querySelector('#btn-reset-polygon')?.addEventListener('click', async () => {
      await apiRequest('PATCH', `/api/panels/${encodeURIComponent(selectedPanel.id)}`, {
        clipPolygon: null,
        edgeCurves: null,
        cornerRadii: null,
      });
      await actions.refreshWorkspace(activePage?.id);
    });

    container.querySelector('#pnl-script')?.addEventListener('change', async (e) => {
      await apiRequest('PATCH', `/api/panels/${encodeURIComponent(selectedPanel.id)}`, {
        scriptText: e.target.value,
      });
      await actions.refreshWorkspace(activePage?.id, false);
    });

    container.querySelector('#pnl-prompt')?.addEventListener('change', async (e) => {
      await apiRequest('PATCH', `/api/panels/${encodeURIComponent(selectedPanel.id)}`, {
        imagePrompt: e.target.value,
      });
      await actions.refreshWorkspace(activePage?.id, false);
    });

    container.querySelector('#pnl-media-select')?.addEventListener('change', async (e) => {
      const nextMediaId = e.target.value || null;
      const patch = nextMediaId
        ? { mediaId: nextMediaId }
        : { mediaId: null, imageZoom: 1, imageOffsetX: 0, imageOffsetY: 0 };
      await apiRequest('PATCH', `/api/panels/${encodeURIComponent(selectedPanel.id)}`, patch);
      if (!nextMediaId) {
        actions.selectPanel(selectedPanel.id, false);
      }
      await actions.refreshWorkspace(activePage?.id);
    });

    container.querySelector('#btn-pnl-clear-media')?.addEventListener('click', async () => {
      await apiRequest('PATCH', `/api/panels/${encodeURIComponent(selectedPanel.id)}`, {
        mediaId: null,
        imageZoom: 1,
        imageOffsetX: 0,
        imageOffsetY: 0,
      });
      actions.selectPanel(selectedPanel.id, false);
      await actions.refreshWorkspace(activePage?.id);
      showToast('Image de fond retirée de la case (conservée dans la bibliothèque).');
    });

    container.querySelector('#pnl-anchor')?.addEventListener('change', async (e) => {
      const anchor = e.target.value;
      const patch = { mediaAnchor: anchor };
      if (anchor === 'center') {
        patch.imageOffsetX = 0;
        patch.imageOffsetY = 0;
      }
      await apiRequest('PATCH', `/api/panels/${encodeURIComponent(selectedPanel.id)}`, patch);
      await actions.refreshWorkspace(activePage?.id);
    });

    container.querySelector('#pnl-fit')?.addEventListener('change', async (e) => {
      await apiRequest('PATCH', `/api/panels/${encodeURIComponent(selectedPanel.id)}`, {
        imageFit: e.target.value,
      });
      await actions.refreshWorkspace(activePage?.id);
    });

    const previewBaseZoom = (rawZoom) => {
      const nextZoom = clampArtworkZoom(rawZoom);
      const panelEl = container.querySelector(`[data-panel-id="${CSS.escape(selectedPanel.id)}"]`);
      const imgEl = panelEl?.querySelector('.board-panel-media');
      const { surfW, surfH } = getPanelSurfaceDims(selectedPanel, contentW, contentH);
      const url = selectedPanel.mediaPath ? resolveMediaUrl(selectedPanel.mediaPath) : '';
      const model = {
        fit: selectedPanel.imageFit === 'contain' ? 'contain' : 'cover',
        zoom: nextZoom,
        offsetX: selectedPanel.imageOffsetX || 0,
        offsetY: selectedPanel.imageOffsetY || 0,
      };
      applyArtworkBoxToEl(imgEl, url, surfW, surfH, model);
      if (!state.selectedLayerId) {
        syncTransformBoxDom(panelEl, selectedPanel, contentW, contentH, imgEl, url, model, 'Fond');
      }
      syncInspectorZoomFields(false, nextZoom);
      return nextZoom;
    };

    const commitBaseZoom = async (rawZoom) => {
      const nextZoom = clampArtworkZoom(rawZoom);
      await apiRequest('PATCH', `/api/panels/${encodeURIComponent(selectedPanel.id)}`, {
        imageZoom: nextZoom,
      });
      await actions.refreshWorkspace(activePage?.id);
    };

    container.querySelector('#pnl-zoom')?.addEventListener('input', (e) => {
      previewBaseZoom(e.target.value);
    });
    container.querySelector('#pnl-zoom')?.addEventListener('change', (e) => {
      commitBaseZoom(e.target.value);
    });
    container.querySelector('#pnl-zoom-num')?.addEventListener('input', (e) => {
      const v = Number(e.target.value);
      if (Number.isFinite(v) && v >= LAYER_ZOOM_MIN && v <= LAYER_ZOOM_MAX) {
        previewBaseZoom(v);
      }
    });
    container.querySelector('#pnl-zoom-num')?.addEventListener('change', (e) => {
      commitBaseZoom(e.target.value);
    });
    container.querySelectorAll('[data-base-zoom-step]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const delta = Number(btn.dataset.baseZoomStep) || 0;
        commitBaseZoom(Number(selectedPanel.imageZoom ?? 1) + delta);
      });
    });
    container.querySelector('[data-base-zoom-reset]')?.addEventListener('click', () => {
      commitBaseZoom(1);
    });
    container.querySelector('#btn-pnl-recenter')?.addEventListener('click', async () => {
      await apiRequest('PATCH', `/api/panels/${encodeURIComponent(selectedPanel.id)}`, {
        imageOffsetX: 0,
        imageOffsetY: 0,
      });
      await actions.refreshWorkspace(activePage?.id);
    });

    // ---- Compositing layers ("couches") ----
    container.querySelector('#btn-switch-move-mode')?.addEventListener('click', () => {
      actions.setBoardMode('move');
    });

    const patchSelectedPanelLayers = async (nextLayers, { selectLayerId = null } = {}) => {
      await apiRequest('PATCH', `/api/panels/${encodeURIComponent(selectedPanel.id)}`, {
        imageLayers: nextLayers,
      });
      if (selectLayerId) {
        state.selectedLayerId = selectLayerId;
      }
      await actions.refreshWorkspace(activePage?.id);
    };

    const currentLayers = () => (selectedPanel.imageLayers || []).map((l) => ({ ...l }));

    container.querySelector('#btn-layer-add')?.addEventListener('click', async () => {
      const selectEl = container.querySelector('#pnl-layer-select');
      const mediaId = selectEl?.value;
      if (!mediaId) {
        showToast('Choisissez d’abord un média dans la bibliothèque.');
        return;
      }
      const layers = currentLayers();
      const newLayer = {
        id: makeLayerId(layers.length),
        mediaId,
        fit: 'contain',
        zoom: 1,
        offsetX: 0,
        offsetY: 0,
      };
      await patchSelectedPanelLayers([...layers, newLayer], { selectLayerId: newLayer.id });
      showToast('Couche superposée dans la case.', 'success');
    });

    container.querySelector('#pnl-layer-upload')?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file || !activePage) return;
      try {
        const dataBase64 = await readFileAsBase64(file);
        const res = await apiRequest(
          'POST',
          `/api/projects/${encodeURIComponent(ws.project.id)}/media`,
          {
            pageNumber: activePage.pageNumber,
            category: 'panel',
            title: file.name.replace(/\.[^.]+$/, ''),
            fileName: file.name,
            mimeType: file.type,
            dataBase64,
          }
        );
        const layers = currentLayers();
        const newLayer = {
          id: makeLayerId(layers.length),
          mediaId: res.asset.id,
          fit: 'contain',
          zoom: 1,
          offsetX: 0,
          offsetY: 0,
        };
        await patchSelectedPanelLayers([...layers, newLayer], { selectLayerId: newLayer.id });
        showToast(`Couche importée (${res.asset.relativePath}).`, 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    container.querySelectorAll('[data-select-base-artwork]').forEach((row) => {
      row.addEventListener('click', () => actions.selectBaseArtwork(selectedPanel.id));
      row.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          e.stopPropagation();
          actions.selectBaseArtwork(selectedPanel.id);
        }
      });
    });

    container.querySelectorAll('[data-layer-row]').forEach((row) => {
      row.addEventListener('click', () => actions.selectLayer(row.dataset.layerRow));
      row.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          e.stopPropagation();
          actions.selectLayer(row.dataset.layerRow);
        }
      });
    });

    const previewLayerZoom = (rawZoom) => {
      const layerId = state.selectedLayerId;
      if (!layerId) return clampArtworkZoom(rawZoom);
      const layer = (selectedPanel.imageLayers || []).find((l) => l.id === layerId);
      if (!layer) return clampArtworkZoom(rawZoom);
      const nextZoom = clampArtworkZoom(rawZoom);
      const panelEl = container.querySelector(`[data-panel-id="${CSS.escape(selectedPanel.id)}"]`);
      const imgEl = panelEl?.querySelector(`[data-layer-id="${CSS.escape(layerId)}"]`);
      const { surfW, surfH } = getPanelSurfaceDims(selectedPanel, contentW, contentH);
      const url = layer.mediaPath ? resolveMediaUrl(layer.mediaPath) : '';
      const model = {
        fit: layer.fit === 'cover' ? 'cover' : 'contain',
        zoom: nextZoom,
        offsetX: layer.offsetX || 0,
        offsetY: layer.offsetY || 0,
      };
      applyArtworkBoxToEl(imgEl, url, surfW, surfH, model);
      const label = layer.mediaTitle || (layer.mediaPath || '').split('/').pop() || 'Couche';
      syncTransformBoxDom(panelEl, selectedPanel, contentW, contentH, imgEl, url, model, label);
      syncInspectorZoomFields(true, nextZoom);
      return nextZoom;
    };

    const commitLayerZoom = async (rawZoom) => {
      const layerId = state.selectedLayerId;
      if (!layerId) return;
      const nextZoom = clampArtworkZoom(rawZoom);
      const nextLayers = currentLayers().map((l) =>
        l.id === layerId ? { ...l, zoom: nextZoom } : l
      );
      await patchSelectedPanelLayers(nextLayers);
    };

    container.querySelector('#pnl-layer-zoom')?.addEventListener('input', (e) => {
      previewLayerZoom(e.target.value);
    });
    container.querySelector('#pnl-layer-zoom')?.addEventListener('change', (e) => {
      commitLayerZoom(e.target.value);
    });
    container.querySelector('#pnl-layer-zoom-num')?.addEventListener('input', (e) => {
      const v = Number(e.target.value);
      if (Number.isFinite(v) && v >= LAYER_ZOOM_MIN && v <= LAYER_ZOOM_MAX) {
        previewLayerZoom(v);
      }
    });
    container.querySelector('#pnl-layer-zoom-num')?.addEventListener('change', (e) => {
      commitLayerZoom(e.target.value);
    });
    container.querySelectorAll('[data-layer-zoom-step]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const layer = currentLayers().find((l) => l.id === state.selectedLayerId);
        if (!layer) return;
        const delta = Number(btn.dataset.layerZoomStep) || 0;
        commitLayerZoom(Number(layer.zoom ?? 1) + delta);
      });
    });
    container.querySelector('[data-layer-zoom-reset]')?.addEventListener('click', () => {
      commitLayerZoom(1);
    });
    container.querySelector('#btn-layer-recenter')?.addEventListener('click', async () => {
      const layerId = state.selectedLayerId;
      if (!layerId) return;
      const nextLayers = currentLayers().map((l) =>
        l.id === layerId ? { ...l, offsetX: 0, offsetY: 0 } : l
      );
      await patchSelectedPanelLayers(nextLayers);
    });

    container.querySelector('#pnl-layer-fit')?.addEventListener('change', async (e) => {
      const layerId = state.selectedLayerId;
      if (!layerId) return;
      const nextLayers = currentLayers().map((l) =>
        l.id === layerId ? { ...l, fit: e.target.value } : l
      );
      await patchSelectedPanelLayers(nextLayers);
    });

    container.querySelectorAll('[data-layer-move]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const layerId = state.selectedLayerId;
        if (!layerId) return;
        const layers = currentLayers();
        const idx = layers.findIndex((l) => l.id === layerId);
        if (idx < 0) return;
        const target = btn.dataset.layerMove === 'up' ? idx + 1 : idx - 1;
        if (target < 0 || target >= layers.length) return;
        [layers[idx], layers[target]] = [layers[target], layers[idx]];
        await patchSelectedPanelLayers(layers);
      });
    });

    container.querySelector('[data-layer-delete]')?.addEventListener('click', async () => {
      const layerId = state.selectedLayerId;
      if (!layerId) return;
      const nextLayers = currentLayers().filter((l) => l.id !== layerId);
      state.selectedLayerId = null;
      await patchSelectedPanelLayers(nextLayers);
      showToast('Couche retirée de la case.');
    });

    container.querySelector('#pnl-upload-file')?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file || !activePage) return;
      try {
        const dataBase64 = await readFileAsBase64(file);
        const res = await apiRequest(
          'POST',
          `/api/projects/${encodeURIComponent(ws.project.id)}/media`,
          {
            pageNumber: activePage.pageNumber,
            category: 'panel',
            title: file.name.replace(/\.[^.]+$/, ''),
            fileName: file.name,
            mimeType: file.type,
            dataBase64,
          }
        );
        await apiRequest('PATCH', `/api/panels/${encodeURIComponent(selectedPanel.id)}`, {
          mediaId: res.asset.id,
        });
        showToast(`Image enregistrée (${res.asset.relativePath}) et placée.`, 'success');
        await actions.refreshWorkspace(activePage.id);
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    container.querySelector('#btn-pnl-llm-prompt')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      if (btn.disabled) return;
      const status = container.querySelector('#pnl-ai-status');
      const scriptText = container.querySelector('#pnl-script').value;
      btn.disabled = true;
      status.hidden = false;
      status.className = 'status-banner';
      status.textContent = 'Génération du prompt via LLM…';
      try {
        const res = await apiRequest('POST', '/api/ai/llm/generate', {
          mode: 'image_prompt',
          format: ws.project.format,
          scriptText,
          referenceMediaId: selectedPanel.mediaId || state.chatContextMediaId || null,
        });
        container.querySelector('#pnl-prompt').value = res.text || '';
        await apiRequest('PATCH', `/api/panels/${encodeURIComponent(selectedPanel.id)}`, {
          imagePrompt: res.text || '',
        });
        await actions.refreshWorkspace(activePage.id, false);
        status.className = 'status-banner is-ok';
        status.textContent = 'Prompt ComfyUI généré.';
      } catch (err) {
        status.className = 'status-banner is-error';
        status.textContent = err.message;
      } finally {
        btn.disabled = false;
      }
    });

    // Populate the workflow picker from the shared workflows/ library, with
    // the settings default preselected, and sync the img2img reference slots
    // (a workflow with N LoadImage nodes expects N references).
    let workflowMetaById = {};
    const syncRefSlots = () => {
      const selectedId = container.querySelector('#pnl-workflow')?.value || '';
      const meta = workflowMetaById[selectedId];
      const refCount = meta?.loadImageCount || 0;
      const refsBox = container.querySelector('#pnl-refs-box');
      if (refsBox) refsBox.hidden = refCount === 0;
      const chk = container.querySelector('#pnl-img2img');
      if (chk) {
        chk.disabled = refCount === 0 || !selectedPanel.mediaId;
        if (chk.disabled) chk.checked = false;
      }
      const label = container.querySelector('#pnl-ref1-label');
      if (label) {
        label.textContent =
          refCount > 1 ? 'Référence 1 : image actuelle de la case' : 'Référence : image actuelle de la case';
      }
      const box2 = container.querySelector('#pnl-ref2-box');
      if (box2) box2.hidden = refCount < 2;
      const box3 = container.querySelector('#pnl-ref3-box');
      if (box3) box3.hidden = refCount < 3;
    };

    (async () => {
      const select = container.querySelector('#pnl-workflow');
      if (!select) return;
      try {
        const [wfRes, settingsRes] = await Promise.all([
          apiRequest('GET', '/api/workflows'),
          apiRequest('GET', '/api/settings').catch(() => ({ settings: null })),
        ]);
        const workflows = (wfRes.workflows || []).filter((w) => !w.error);
        workflowMetaById = Object.fromEntries(workflows.map((w) => [w.id, w]));
        const options = workflows
          .map(
            (w) =>
              `<option value="${escapeHtml(w.id)}">${escapeHtml(w.name)}${w.hasLoadImage ? ` · ${w.loadImageCount} réf.` : ''}</option>`
          )
          .join('');
        select.insertAdjacentHTML('beforeend', options);
        const wantI2iPreset =
          Boolean(state.chatPreferI2i && selectedPanel.mediaId && selectedPanel.mediaId === state.chatContextMediaId);
        const i2iPick =
          settingsRes.settings?.comfyui?.defaultI2iWorkflowId ||
          workflows.find((w) => w.loadImageCount === 1)?.id ||
          workflows.find((w) => w.hasLoadImage)?.id ||
          '';
        select.value = wantI2iPreset && i2iPick
          ? i2iPick
          : settingsRes.settings?.comfyui?.defaultWorkflowId || '';
        if (!select.value) select.selectedIndex = 0;

        const mediaOptions = ws.mediaAssets
          .map(
            (m) =>
              `<option value="${escapeHtml(m.id)}">${escapeHtml(m.title || m.relativePath.split('/').pop())}</option>`
          )
          .join('');
        for (const slot of ['#pnl-ref2', '#pnl-ref3']) {
          const el = container.querySelector(slot);
          if (el) el.innerHTML = `<option value="">Aucune…</option>${mediaOptions}`;
        }
        syncRefSlots();
        if (wantI2iPreset) {
          const chk = container.querySelector('#pnl-img2img');
          if (chk && !chk.disabled) chk.checked = true;
        }
      } catch {
        // Keep the single "Défaut des réglages" option on failure.
      }
      select.addEventListener('change', syncRefSlots);
      syncRefSlots();
    })();

    container.querySelector('#btn-pnl-comfy-gen')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      if (btn.disabled) return;
      const status = container.querySelector('#pnl-ai-status');
      const prompt = container.querySelector('#pnl-prompt').value.trim();
      if (!prompt) {
        showToast('Renseignez un prompt visuel avant de lancer ComfyUI.', 'error');
        return;
      }
      const selectedWfId = container.querySelector('#pnl-workflow')?.value || '';
      const refCount = workflowMetaById[selectedWfId]?.loadImageCount || 0;
      let referenceMediaIds = [];
      if (refCount > 0) {
        if (container.querySelector('#pnl-img2img')?.checked && selectedPanel.mediaId) {
          referenceMediaIds.push(selectedPanel.mediaId);
        }
        const extraRefs = [
          container.querySelector('#pnl-ref2')?.value,
          container.querySelector('#pnl-ref3')?.value,
        ];
        for (const id of extraRefs.slice(0, refCount - 1)) {
          if (id) referenceMediaIds.push(id);
        }
        if (referenceMediaIds.length !== refCount) {
          showToast(
            `Ce workflow attend ${refCount} image${refCount > 1 ? 's' : ''} de référence (${referenceMediaIds.length} sélectionnée${referenceMediaIds.length > 1 ? 's' : ''}).`,
            'error'
          );
          return;
        }
      }
      btn.disabled = true;
      status.hidden = false;
      status.className = 'status-banner';
      status.textContent = refCount > 0
        ? `Envoi à ComfyUI (img2img ×${refCount}, ratio exact de la case)…`
        : 'Envoi à ComfyUI au ratio exact de la case…';
      try {
        const res = await apiRequest('POST', '/api/ai/comfy/generate', {
          projectId: ws.project.id,
          pageId: activePage.id,
          panelId: selectedPanel.id,
          prompt,
          workflowId: selectedWfId || null,
          referenceMediaIds: referenceMediaIds.length > 0 ? referenceMediaIds : null,
        });
        status.className = 'status-banner is-ok';
        status.textContent = `Image générée (${res.dimensions.width}×${res.dimensions.height}) : ${res.asset.relativePath}`;
        await actions.refreshWorkspace(activePage.id);
      } catch (err) {
        status.className = 'status-banner is-error';
        status.textContent = err.message;
      } finally {
        btn.disabled = false;
      }
    });

    container.querySelector('#btn-delete-panel')?.addEventListener('click', async () => {
      await apiRequest('DELETE', `/api/panels/${encodeURIComponent(selectedPanel.id)}`);
      actions.clearSelection();
      await actions.refreshWorkspace(activePage?.id);
    });
  }

  if (selectedBubble) {
    container.querySelector('#bbl-type')?.addEventListener('change', async (e) => {
      await apiRequest('PATCH', `/api/bubbles/${encodeURIComponent(selectedBubble.id)}`, {
        type: e.target.value,
      });
      await actions.refreshWorkspace(activePage?.id);
    });
    container.querySelector('#bbl-tail-style')?.addEventListener('change', async (e) => {
      await apiRequest('PATCH', `/api/bubbles/${encodeURIComponent(selectedBubble.id)}`, {
        tailStyle: e.target.value,
      });
      await actions.refreshWorkspace(activePage?.id);
    });
    container.querySelector('#bbl-locked')?.addEventListener('change', async (e) => {
      await apiRequest('PATCH', `/api/bubbles/${encodeURIComponent(selectedBubble.id)}`, {
        positionLocked: e.target.checked,
      });
      await actions.refreshWorkspace(activePage?.id);
    });
    container.querySelector('#bbl-speaker')?.addEventListener('change', async (e) => {
      await apiRequest('PATCH', `/api/bubbles/${encodeURIComponent(selectedBubble.id)}`, {
        speaker: e.target.value,
      });
      await actions.refreshWorkspace(activePage?.id, false);
    });
    container.querySelector('#bbl-text')?.addEventListener('change', async (e) => {
      await apiRequest('PATCH', `/api/bubbles/${encodeURIComponent(selectedBubble.id)}`, {
        text: e.target.value,
      });
      await actions.refreshWorkspace(activePage?.id);
    });
    container.querySelector('#bbl-font')?.addEventListener('change', async (e) => {
      await apiRequest('PATCH', `/api/bubbles/${encodeURIComponent(selectedBubble.id)}`, {
        fontSize: Number(e.target.value),
      });
      await actions.refreshWorkspace(activePage?.id);
    });
    container.querySelector('#bbl-align')?.addEventListener('change', async (e) => {
      await apiRequest('PATCH', `/api/bubbles/${encodeURIComponent(selectedBubble.id)}`, {
        align: e.target.value,
      });
      await actions.refreshWorkspace(activePage?.id);
    });
    container.querySelector('#btn-bbl-llm')?.addEventListener('click', async () => {
      const status = container.querySelector('#bbl-ai-status');
      status.hidden = false;
      status.className = 'status-banner';
      status.textContent = 'Reformulation via LLM…';
      try {
        const res = await apiRequest('POST', '/api/ai/llm/generate', {
          mode: 'rewrite_dialogue',
          format: ws.project.format,
          dialogue: container.querySelector('#bbl-text').value,
        });
        await apiRequest('PATCH', `/api/bubbles/${encodeURIComponent(selectedBubble.id)}`, {
          text: res.text,
        });
        await actions.refreshWorkspace(activePage?.id);
      } catch (err) {
        status.className = 'status-banner is-error';
        status.textContent = err.message;
      }
    });
    container.querySelector('#btn-delete-bubble')?.addEventListener('click', async () => {
      await apiRequest('DELETE', `/api/bubbles/${encodeURIComponent(selectedBubble.id)}`);
      actions.clearSelection();
      await actions.refreshWorkspace(activePage?.id);
    });
  }

  if (!selectedPanel && !selectedBubble && activePage) {
    container.querySelector('#proj-format')?.addEventListener('change', async (e) => {
      try {
        await apiRequest('PATCH', `/api/projects/${encodeURIComponent(ws.project.id)}`, {
          format: e.target.value,
        });
        await actions.refreshWorkspace(activePage.id);
        showToast('Format du projet mis à jour.', 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    container.querySelector('#pg-title')?.addEventListener('change', async (e) => {
      await apiRequest('PATCH', `/api/pages/${encodeURIComponent(activePage.id)}`, {
        title: e.target.value,
      });
      await actions.refreshWorkspace(activePage.id);
    });
    container.querySelector('#pg-notes')?.addEventListener('change', async (e) => {
      await apiRequest('PATCH', `/api/pages/${encodeURIComponent(activePage.id)}`, {
        notes: e.target.value,
      });
      await actions.refreshWorkspace(activePage.id, false);
    });
    container.querySelector('#pg-margin')?.addEventListener('change', async (e) => {
      await apiRequest('PATCH', `/api/pages/${encodeURIComponent(activePage.id)}`, {
        margin: Number(e.target.value),
      });
      await actions.refreshWorkspace(activePage.id);
    });
    container.querySelector('#pg-gutter')?.addEventListener('change', async (e) => {
      await apiRequest('PATCH', `/api/pages/${encodeURIComponent(activePage.id)}`, {
        gutter: Number(e.target.value),
      });
      await actions.refreshWorkspace(activePage.id);
    });
    container.querySelector('#btn-delete-page')?.addEventListener('click', async () => {
      await apiRequest('DELETE', `/api/pages/${encodeURIComponent(activePage.id)}`);
      await actions.refreshWorkspace();
      showToast('Planche supprimée.', 'success');
    });
  }
}
