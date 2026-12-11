import { resolveMediaUrl } from './api.js';
import {
  computeEdgeGeometry,
  computePanelShapeOverflow,
  hasCornerRadii,
  hasNonDefaultShape,
  parseCornerRadii,
  parseEdgeCurves,
  parseEdgeModes,
  parsePolygonVertices,
} from '/shared/panel-geometry.mjs';

function loadImage(src) {
  return new Promise((resolve) => {
    if (!src) {
      resolve(null);
      return;
    }
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function wrapTextLines(ctx, text, maxWidth) {
  const paragraphs = String(text || '').split('\n');
  const lines = [];
  for (const para of paragraphs) {
    const words = para.split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      lines.push('');
      continue;
    }
    let current = words[0];
    for (let i = 1; i < words.length; i += 1) {
      const candidate = `${current} ${words[i]}`;
      if (ctx.measureText(candidate).width <= maxWidth) {
        current = candidate;
      } else {
        lines.push(current);
        current = words[i];
      }
    }
    lines.push(current);
  }
  return lines;
}

function drawRoundedRectPath(ctx, x, y, w, h, r) {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function drawBubbleShape(ctx, bubble, bx, by, bw, bh, tx, ty, scale) {
  const cx = bx + bw / 2;
  const cy = by + bh / 2;

  ctx.save();
  ctx.fillStyle = bubble.type === 'caption' ? '#fffdf8' : '#ffffff';
  ctx.strokeStyle = '#18181b';
  ctx.lineWidth = Math.max(1.5, 2.4 * scale);
  ctx.lineJoin = 'round';

  if (bubble.type === 'caption') {
    ctx.fillRect(bx, by, bw, bh);
    ctx.strokeRect(bx, by, bw, bh);
    ctx.restore();
    return;
  }

  if (bubble.type === 'thought') {
    const dx = tx - cx;
    const dy = ty - cy;
    for (const t of [0.68, 0.86]) {
      const dotR = (t === 0.68 ? 7 : 4.5) * scale;
      ctx.beginPath();
      ctx.arc(cx + dx * t, cy + dy * t, dotR, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    const bumps = 12;
    ctx.beginPath();
    for (let i = 0; i <= bumps; i += 1) {
      const a0 = (i / bumps) * Math.PI * 2;
      const a1 = ((i + 0.5) / bumps) * Math.PI * 2;
      const a2 = ((i + 1) / bumps) * Math.PI * 2;
      const x1 = cx + Math.cos(a1) * (bw * 0.56);
      const y1 = cy + Math.sin(a1) * (bh * 0.58);
      const x2 = cx + Math.cos(a2) * (bw * 0.48);
      const y2 = cy + Math.sin(a2) * (bh * 0.48);
      if (i === 0) {
        ctx.moveTo(cx + Math.cos(a0) * (bw * 0.48), cy + Math.sin(a0) * (bh * 0.48));
      }
      ctx.quadraticCurveTo(x1, y1, x2, y2);
    }
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
    return;
  }

  if (bubble.type === 'shout') {
    const spikes = 16;
    ctx.beginPath();
    for (let i = 0; i < spikes * 2; i += 1) {
      const angle = (i / (spikes * 2)) * Math.PI * 2;
      const rx = i % 2 === 0 ? bw * 0.56 : bw * 0.42;
      const ry = i % 2 === 0 ? bh * 0.58 : bh * 0.42;
      const px = cx + Math.cos(angle) * rx;
      const py = cy + Math.sin(angle) * ry;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
    return;
  }

  // Standard speech or dashed whisper oval + tail
  if (bubble.type === 'whisper') {
    ctx.setLineDash([Math.max(4, 6 * scale), Math.max(3, 5 * scale)]);
  }

  const angle = Math.atan2(ty - cy, tx - cx);
  const spread = 0.24;
  const base1x = cx + Math.cos(angle - spread) * (bw * 0.4);
  const base1y = cy + Math.sin(angle - spread) * (bh * 0.4);
  const base2x = cx + Math.cos(angle + spread) * (bw * 0.4);
  const base2y = cy + Math.sin(angle + spread) * (bh * 0.4);
  const isCurved = bubble.tailStyle === 'curved';
  const perpX = -(ty - cy) * 0.22;
  const perpY = (tx - cx) * 0.22;
  const c1x = (base1x + tx) / 2 + perpX;
  const c1y = (base1y + ty) / 2 + perpY;
  const c2x = (base2x + tx) / 2 + perpX * 0.55;
  const c2y = (base2y + ty) / 2 + perpY * 0.55;

  const traceTail = () => {
    ctx.beginPath();
    ctx.moveTo(base1x, base1y);
    if (isCurved) {
      ctx.quadraticCurveTo(c1x, c1y, tx, ty);
      ctx.quadraticCurveTo(c2x, c2y, base2x, base2y);
    } else {
      ctx.lineTo(tx, ty);
      ctx.lineTo(base2x, base2y);
    }
    ctx.closePath();
  };

  traceTail();
  ctx.fill();
  ctx.stroke();

  ctx.beginPath();
  ctx.ellipse(cx, cy, bw / 2, bh / 2, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  ctx.setLineDash([]);

  // Cover inner tail-to-ellipse seam cleanly
  traceTail();
  ctx.fill();

  const inset = Math.max(1.2, ctx.lineWidth * 0.65);
  ctx.beginPath();
  ctx.ellipse(cx, cy, Math.max(4, bw / 2 - inset), Math.max(4, bh / 2 - inset), 0, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();
}

function traceRoundedRectLocal(ctx, cornerRadii) {
  const [tl, tr, br, bl] = parseCornerRadii(cornerRadii).map((r) =>
    Math.abs(r) < 0.15 ? 0 : Math.abs(r)
  );
  const addCorner = (r, entry, exit, t0, t3) => {
    if (r < 0.15) return;
    const k = 0.5522847498;
    ctx.bezierCurveTo(
      entry[0] + t0[0] * r * k,
      entry[1] + t0[1] * r * k,
      exit[0] - t3[0] * r * k,
      exit[1] - t3[1] * r * k,
      exit[0],
      exit[1]
    );
  };
  const trR = tr;
  const brR = br;
  const blR = bl;
  const tlR = tl;

  ctx.moveTo(tlR, 0);
  ctx.lineTo(100 - trR, 0);
  addCorner(tr, [100 - trR, 0], [100, trR], [1, 0], [0, 1]);
  ctx.lineTo(100, 100 - brR);
  addCorner(br, [100, 100 - brR], [100 - brR, 100], [0, 1], [-1, 0]);
  ctx.lineTo(blR, 100);
  addCorner(bl, [blR, 100], [0, 100 - blR], [-1, 0], [0, -1]);
  ctx.lineTo(0, tlR);
  addCorner(tl, [0, tlR], [tlR, 0], [0, -1], [1, 0]);
  ctx.closePath();
}

function tracePanelShape(ctx, px, py, pw, ph, panel, scale) {
  if (panel.clipPolygon) {
    const verts = parsePolygonVertices(panel.clipPolygon);
    const curves = parseEdgeCurves(panel.edgeCurves, verts.length);
    const modes = parseEdgeModes(panel.edgeModes, verts.length);
    const sx = pw / 100;
    const sy = ph / 100;
    ctx.beginPath();
    for (let i = 0; i < verts.length; i += 1) {
      const p0 = verts[i];
      const p1 = verts[(i + 1) % verts.length];
      const g = computeEdgeGeometry(p0, p1, curves[i], sx, sy);
      if (i === 0) ctx.moveTo(px + g.x0, py + g.y0);
      if (Math.abs(curves[i]) > 0.15) {
        if (modes[i] === 'peak') {
          ctx.lineTo(px + g.hx, py + g.hy);
          ctx.lineTo(px + g.x1, py + g.y1);
        } else {
          ctx.quadraticCurveTo(px + g.cx, py + g.cy, px + g.x1, py + g.y1);
        }
      } else {
        ctx.lineTo(px + g.x1, py + g.y1);
      }
    }
    ctx.closePath();
    return;
  }
  if (hasCornerRadii(panel)) {
    ctx.save();
    ctx.translate(px, py);
    ctx.scale(pw / 100, ph / 100);
    ctx.beginPath();
    traceRoundedRectLocal(ctx, panel.cornerRadii);
    ctx.restore();
    return;
  }
  if (hasNonDefaultShape(panel)) {
    const verts = parsePolygonVertices(panel.clipPolygon);
    const curves = parseEdgeCurves(panel.edgeCurves, verts.length);
    const modes = parseEdgeModes(panel.edgeModes, verts.length);
    const sx = pw / 100;
    const sy = ph / 100;
    ctx.beginPath();
    for (let i = 0; i < verts.length; i += 1) {
      const p0 = verts[i];
      const p1 = verts[(i + 1) % verts.length];
      const g = computeEdgeGeometry(p0, p1, curves[i], sx, sy);
      if (i === 0) ctx.moveTo(px + g.x0, py + g.y0);
      if (Math.abs(curves[i]) > 0.15) {
        if (modes[i] === 'peak') {
          ctx.lineTo(px + g.hx, py + g.hy);
          ctx.lineTo(px + g.x1, py + g.y1);
        } else {
          ctx.quadraticCurveTo(px + g.cx, py + g.cy, px + g.x1, py + g.y1);
        }
      } else {
        ctx.lineTo(px + g.x1, py + g.y1);
      }
    }
    ctx.closePath();
    return;
  }
  drawRoundedRectPath(ctx, px, py, pw, ph, (panel.borderRadius || 0) * scale);
}

export async function renderPageToCanvas(page, panels, bubbles, project, { scale = 1 } = {}) {
  const width = Math.round((page.pageWidth || 1654) * scale);
  const height = Math.round((page.pageHeight || 2339) * scale);
  const margin = (page.margin || 48) * scale;
  const contentW = width - margin * 2;
  const contentH = height - margin * 2;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);

  const loadedImages = await Promise.all(
    panels.map((p) => loadImage(resolveMediaUrl(p.mediaPath)))
  );

  // Phase 1: paper backgrounds for every panel.
  for (let i = 0; i < panels.length; i += 1) {
    const panel = panels[i];
    const px = margin + (panel.x / 100) * contentW;
    const py = margin + (panel.y / 100) * contentH;
    const pw = (panel.w / 100) * contentW;
    const ph = (panel.h / 100) * contentH;
    ctx.save();
    tracePanelShape(ctx, px, py, pw, ph, panel, scale);
    ctx.clip();
    ctx.fillStyle = '#faf9f6';
    ctx.fillRect(px - 600, py - 600, pw + 1200, ph + 1200);
    ctx.restore();
  }

  // Phase 2: images — drawn after every background so an outward bulge
  // ("excroissance") paints its artwork over the neighbour's paper.
  for (let i = 0; i < panels.length; i += 1) {
    const panel = panels[i];
    const img = loadedImages[i];
    const px = margin + (panel.x / 100) * contentW;
    const py = margin + (panel.y / 100) * contentH;
    const pw = (panel.w / 100) * contentW;
    const ph = (panel.h / 100) * contentH;

    ctx.save();
    tracePanelShape(ctx, px, py, pw, ph, panel, scale);
    ctx.clip();

    if (img) {
      if (project.grayscale) {
        ctx.filter = 'grayscale(100%) contrast(1.12)';
      }
      const zoom = Number(panel.imageZoom || 1);
      // The image covers the shape's full extent (incl. outward bulges),
      // then the panel clip crops it — same extended box as the board.
      const ov = computePanelShapeOverflow(panel);
      const boxX = px - (ov.left / 100) * pw;
      const boxY = py - (ov.top / 100) * ph;
      const boxW = pw * (1 + (ov.left + ov.right) / 100);
      const boxH = ph * (1 + (ov.top + ov.bottom) / 100);
      const imgRatio = img.width / img.height;
      const boxRatio = boxW / boxH;
      let drawW;
      let drawH;
      if (panel.imageFit === 'contain') {
        if (imgRatio > boxRatio) {
          drawW = boxW * zoom;
          drawH = drawW / imgRatio;
        } else {
          drawH = boxH * zoom;
          drawW = drawH * imgRatio;
        }
      } else {
        if (imgRatio > boxRatio) {
          drawH = boxH * zoom;
          drawW = drawH * imgRatio;
        } else {
          drawW = boxW * zoom;
          drawH = drawW / imgRatio;
        }
      }
      // Même formule qu'object-position en CSS (50 % + offset/2) : le rendu exporté
      // suit le déplacement de l'atelier, y compris les sorties partielles hors cadre
      // (l'image est rognée par le clip de la case, le fond reste visible).
      const posXPct = (50 + Number(panel.imageOffsetX || 0) / 2) / 100;
      const posYPct = (50 + Number(panel.imageOffsetY || 0) / 2) / 100;
      const dx = boxX + (boxW - drawW) * posXPct;
      const dy = boxY + (boxH - drawH) * posYPct;
      ctx.drawImage(img, dx, dy, drawW, drawH);
      ctx.filter = 'none';

      if (project.screentone) {
        ctx.fillStyle = 'rgba(24, 24, 27, 0.08)';
        const step = Math.max(4, Math.round(6 * scale));
        for (let sx = boxX; sx < boxX + boxW; sx += step) {
          for (let sy = boxY; sy < boxY + boxH; sy += step) {
            ctx.fillRect(sx, sy, Math.max(1, scale), Math.max(1, scale));
          }
        }
      }
    }
    ctx.restore();
  }

  // Phase 3: borders always on top.
  for (let i = 0; i < panels.length; i += 1) {
    const panel = panels[i];
    const px = margin + (panel.x / 100) * contentW;
    const py = margin + (panel.y / 100) * contentH;
    const pw = (panel.w / 100) * contentW;
    const ph = (panel.h / 100) * contentH;
    ctx.save();
    tracePanelShape(ctx, px, py, pw, ph, panel, scale);
    ctx.strokeStyle = '#18181b';
    ctx.lineWidth = Math.max(1.5, (panel.borderWidth || 2.5) * scale);
    ctx.stroke();
    ctx.restore();
  }

  for (const bubble of bubbles) {
    const bx = margin + (bubble.x / 100) * contentW;
    const by = margin + (bubble.y / 100) * contentH;
    const bw = (bubble.w / 100) * contentW;
    const bh = (bubble.h / 100) * contentH;
    const tx = margin + (bubble.tailX / 100) * contentW;
    const ty = margin + (bubble.tailY / 100) * contentH;

    drawBubbleShape(ctx, bubble, bx, by, bw, bh, tx, ty, scale);

    ctx.save();
    const fontSize = Math.round((bubble.fontSize || 15) * (width / 820));
    ctx.font = `${bubble.type === 'shout' ? 700 : 600} ${fontSize}px "Bricolage Grotesque", "Trebuchet MS", sans-serif`;
    ctx.fillStyle = '#18181b';
    ctx.textAlign = bubble.align === 'left' ? 'left' : bubble.align === 'right' ? 'right' : 'center';
    ctx.textBaseline = 'middle';

    const paddingX = bubble.type === 'caption' ? bw * 0.1 : bw * 0.17;
    const lines = wrapTextLines(ctx, bubble.text, Math.max(40, bw - paddingX * 2));
    const lineHeight = fontSize * 1.24;
    const totalTextH = lines.length * lineHeight;
    let startY = by + (bh - totalTextH) / 2 + lineHeight / 2;
    const textX =
      bubble.align === 'left'
        ? bx + paddingX
        : bubble.align === 'right'
        ? bx + bw - paddingX
        : bx + bw / 2;

    for (const line of lines) {
      ctx.fillText(line, textX, startY);
      startY += lineHeight;
    }
    ctx.restore();
  }

  return canvas;
}

export async function renderWebtoonStripToCanvas(pages, allPanels, allBubbles, project, { scale = 1 } = {}) {
  const rendered = [];
  for (const page of pages) {
    const pPanels = allPanels.filter((p) => p.pageId === page.id);
    const pBubbles = allBubbles.filter((b) => b.pageId === page.id);
    rendered.push(await renderPageToCanvas(page, pPanels, pBubbles, project, { scale }));
  }

  const totalWidth = Math.max(...rendered.map((c) => c.width), 800);
  const totalHeight = rendered.reduce((sum, c) => sum + c.height, 0);
  const strip = document.createElement('canvas');
  strip.width = totalWidth;
  strip.height = totalHeight;
  const ctx = strip.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, totalWidth, totalHeight);

  let y = 0;
  for (const c of rendered) {
    ctx.drawImage(c, (totalWidth - c.width) / 2, y);
    y += c.height;
  }
  return strip;
}
