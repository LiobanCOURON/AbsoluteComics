/**
 * Canonical inter-panel gap ("ecart inter-case fixe"), in page coordinates (%).
 * Single value for every panel and every direction (top/bottom/left/right):
 * it NEVER depends on the spacing panels happen to have when the checkbox is
 * ticked or when a resize starts. Callers pass the page-derived value
 * (fixedGapPctForPage); the default 2.4 matches the template layouts.
 */
export const FIXED_GAP_PCT = 2.4;

export function resolveFixedGapPct(gapPct) {
  const g = Number(gapPct);
  if (!Number.isFinite(g) || g <= 0) return FIXED_GAP_PCT;
  return round1(clamp(g, 0.5, 8));
}

/** Fixed gap (%) derived from a page's gutter (px), same rule as template layout. Accepts camelCase or snake_case page rows. */
export function fixedGapPctForPage(page) {
  if (!page) return FIXED_GAP_PCT;
  const gutter = Number(page.gutter);
  const width = Math.max(400, Number(page.pageWidth ?? page.page_width) || 400);
  if (!Number.isFinite(gutter) || gutter <= 0) return FIXED_GAP_PCT;
  return resolveFixedGapPct(Math.max(0.8, (gutter / width) * 100));
}

/**
 * Placement for a newly added panel ("+ Case"): a free rectangle that does not
 * overlap any existing panel and sits exactly one canonical gap away from its
 * neighbours, so the new panel takes part in fixed-gap dynamic resizing from
 * the start. Returns null when the page is already full (the caller then
 * falls back to splitting the largest panel). Coordinates are page % (0..100).
 */
export function computeNewPanelPlacement(panels, gapPct = FIXED_GAP_PCT, preferred = {}) {
  const GAP = resolveFixedGapPct(gapPct);
  if (!panels || panels.length === 0) return { x: 0, y: 0, w: 100, h: 100 };

  const prefW = clamp(Number(preferred.w) || 40, 8, 100);
  const prefH = clamp(Number(preferred.h) || 32, 8, 100);
  const EPS = 0.01;
  const overlapsAny = (r) =>
    panels.some(
      (p) =>
        r.x < p.x + p.w - EPS &&
        r.x + r.w > p.x + EPS &&
        r.y < p.y + p.h - EPS &&
        r.y + r.h > p.y + EPS
    );
  const inside = (r) =>
    r.x >= -EPS && r.y >= -EPS && r.x + r.w <= 100 + EPS && r.y + r.h <= 100 + EPS;

  const candidates = [];
  const seen = new Set();
  const push = (x, y, w, h) => {
    const r = { x: round1(x), y: round1(y), w: round1(w), h: round1(h) };
    const key = `${r.x},${r.y},${r.w},${r.h}`;
    if (seen.has(key) || !inside(r)) return;
    seen.add(key);
    candidates.push(r);
  };

  // Preferred-size anchors snapped one canonical gap from existing edges.
  const xs = [0, 100 - prefW];
  const ys = [0, 100 - prefH];
  for (const p of panels) {
    xs.push(p.x + p.w + GAP, p.x - GAP - prefW);
    ys.push(p.y + p.h + GAP, p.y - GAP - prefH);
  }
  for (const x of xs) for (const y of ys) push(x, y, prefW, prefH);

  // Same-size slots beside each panel (fits a freed slot of a templated page).
  for (const p of panels) {
    push(p.x + p.w + GAP, p.y, p.w, p.h);
    push(p.x - GAP - p.w, p.y, p.w, p.h);
    push(p.x, p.y + p.h + GAP, p.w, p.h);
    push(p.x, p.y - GAP - p.h, p.w, p.h);
  }

  candidates.sort((a, b) => a.y - b.y || a.x - b.x);
  for (const r of candidates) {
    if (!overlapsAny(r)) return r;
  }
  return null;
}

export function parsePolygonVertices(clipPolygon) {
  if (!clipPolygon) {
    return [
      [0, 0],
      [100, 0],
      [100, 100],
      [0, 100],
    ];
  }
  const pts = String(clipPolygon)
    .split(',')
    .map((pair) => pair.trim().split(/\s+/).map(Number))
    .filter((pair) => pair.length === 2 && Number.isFinite(pair[0]) && Number.isFinite(pair[1]));
  if (pts.length < 3) {
    return [
      [0, 0],
      [100, 0],
      [100, 100],
      [0, 100],
    ];
  }
  return pts.map(([x, y]) => [round1(clamp(x, 0, 100)), round1(clamp(y, 0, 100))]);
}

export function formatPolygonVertices(vertices) {
  return vertices.map(([x, y]) => `${round1(clamp(x, 0, 100))} ${round1(clamp(y, 0, 100))}`).join(', ');
}

export function parseEdgeCurves(edgeCurvesJson, vertexCount = 4) {
  let arr = [];
  if (Array.isArray(edgeCurvesJson)) {
    arr = edgeCurvesJson;
  } else if (typeof edgeCurvesJson === 'string' && edgeCurvesJson.trim()) {
    try {
      const parsed = JSON.parse(edgeCurvesJson);
      if (Array.isArray(parsed)) arr = parsed;
    } catch {
      arr = [];
    }
  }
  const out = [];
  for (let i = 0; i < vertexCount; i += 1) {
    const val = Number(arr[i] ?? 0);
    out.push(Number.isFinite(val) ? round1(clamp(val, -28, 28)) : 0);
  }
  return out;
}

/**
 * Per-edge deformation style: 'curve' (smooth quadratic arc, default) or
 * 'peak' (two straight segments meeting at the displaced midpoint — "droit").
 * Stored as a JSON array parallel to edgeCurves.
 */
export function parseEdgeModes(edgeModesJson, vertexCount = 4) {
  let arr = [];
  if (Array.isArray(edgeModesJson)) {
    arr = edgeModesJson;
  } else if (typeof edgeModesJson === 'string' && edgeModesJson.trim()) {
    try {
      const parsed = JSON.parse(edgeModesJson);
      if (Array.isArray(parsed)) arr = parsed;
    } catch {
      arr = [];
    }
  }
  const out = [];
  for (let i = 0; i < vertexCount; i += 1) {
    out.push(arr[i] === 'peak' ? 'peak' : 'curve');
  }
  return out;
}

export function formatEdgeModes(modes = [], vertexCount = 4) {
  return JSON.stringify(parseEdgeModes(modes, vertexCount));
}

export function parseCornerRadii(cornerRadiiJson) {
  let arr = [];
  if (Array.isArray(cornerRadiiJson)) {
    arr = cornerRadiiJson;
  } else if (typeof cornerRadiiJson === 'string' && cornerRadiiJson.trim()) {
    try {
      const parsed = JSON.parse(cornerRadiiJson);
      if (Array.isArray(parsed)) arr = parsed;
    } catch {
      arr = [];
    }
  }
  const out = [];
  for (let i = 0; i < 4; i += 1) {
    const val = Number(arr[i] ?? 0);
    out.push(Number.isFinite(val) ? round1(clamp(val, -40, 40)) : 0);
  }
  return out;
}

export function formatCornerRadii(radii = []) {
  return JSON.stringify(parseCornerRadii(radii));
}

/**
 * Per-vertex corner radii for polygons (a converted rectangle keeps its
 * rounded corners: one entry per vertex, 0 = sharp). Pads/truncates to the
 * vertex count; negative (forward) values are meaningless on a polygon and
 * are read as their absolute inward cut.
 */
export function parseVertexRadii(cornerRadiiJson, vertexCount = 4) {
  let arr = [];
  if (Array.isArray(cornerRadiiJson)) {
    arr = cornerRadiiJson;
  } else if (typeof cornerRadiiJson === 'string' && cornerRadiiJson.trim()) {
    try {
      const parsed = JSON.parse(cornerRadiiJson);
      if (Array.isArray(parsed)) arr = parsed;
    } catch {
      arr = [];
    }
  }
  const out = [];
  for (let i = 0; i < vertexCount; i += 1) {
    const val = Number(arr[i] ?? 0);
    out.push(Number.isFinite(val) ? round1(clamp(Math.abs(val), 0, 40)) : 0);
  }
  return out;
}

/** Length-preserving serializer for per-vertex radii arrays. */
export function formatVertexRadii(radii = []) {
  const out = radii.map((r) => {
    const val = Number(r);
    return Number.isFinite(val) ? round1(clamp(val, -40, 40)) : 0;
  });
  return JSON.stringify(out.length ? out : [0, 0, 0, 0]);
}

export function hasCornerRadii(panel) {
  return parseCornerRadii(panel?.cornerRadii).some((r) => Math.abs(r) > 0.2);
}

export function hasNonDefaultShape(panel) {
  if (panel?.clipPolygon) return true;
  if (hasCornerRadii(panel)) return true;
  const curves = parseEdgeCurves(panel?.edgeCurves, 4);
  return curves.some((c) => Math.abs(c) > 0.2);
}

/**
 * Builds a rounded-rectangle path in a 0..100 local coordinate system.
 * Corner order: top-left, top-right, bottom-right, bottom-left.
 *
 * A negative radius marks a corner rounded "en avant": the caller grows the
 * panel bounding rect by |radius| so the arc can bulge outside the original
 * panel without changing the path maths. Rendering therefore always uses the
 * absolute value for the arc radius.
 */
export function buildRoundedRectPathData(cornerRadii, width = 100, height = 100) {
  const radii = parseCornerRadii(cornerRadii).map((r) => Math.abs(r));
  const scaleX = width / 100;
  const scaleY = height / 100;
  const pt = (x, y) => `${(x * scaleX).toFixed(2)} ${(y * scaleY).toFixed(2)}`;
  const parts = [];
  const [tl, tr, br, bl] = radii.map((r) => (r < 0.15 ? 0 : r));

  const addCorner = (r, entry, exit, t0, t3) => {
    if (r < 0.15) return;
    const k = 0.5522847498;
    const c1 = [entry[0] + t0[0] * r * k, entry[1] + t0[1] * r * k];
    const c2 = [exit[0] - t3[0] * r * k, exit[1] - t3[1] * r * k];
    parts.push(
      `C ${pt(c1[0], c1[1])} ${pt(c2[0], c2[1])} ${pt(exit[0], exit[1])}`
    );
  };

  // Start on the top edge just after the top-left corner.
  parts.push(`M ${pt(tl, 0)}`);
  parts.push(`L ${pt(100 - tr, 0)}`);
  addCorner(tr, [100 - tr, 0], [100, tr], [1, 0], [0, 1]);
  parts.push(`L ${pt(100, 100 - br)}`);
  addCorner(br, [100, 100 - br], [100 - br, 100], [0, 1], [-1, 0]);
  parts.push(`L ${pt(bl, 100)}`);
  addCorner(bl, [bl, 100], [0, 100 - bl], [-1, 0], [0, -1]);
  parts.push(`L ${pt(0, tl)}`);
  addCorner(tl, [0, tl], [tl, 0], [0, -1], [1, 0]);

  parts.push('Z');
  return parts.join(' ');
}

/**
 * Unified rectangle outline: rounded corners AND curved/peaked edges combined.
 * Edge order: top, right, bottom, left. A positive curve bulges outward
 * (screen coordinates, clockwise edges) — an "excroissance"; mode 'peak'
 * renders two straight segments meeting at the displaced midpoint ("en
 * pointe"), the default renders a quadratic arc. Corner radii follow
 * buildRoundedRectPathData (negative = forward, drawn with |r|). Returned
 * segments carry coordinates already scaled to the requested pixel size, so
 * the SVG serializer and the canvas walker share one source of truth.
 */
export function buildRectShapeSegments(cornerRadii, edgeCurves, edgeModes, width = 100, height = 100) {
  const radii = parseCornerRadii(cornerRadii).map((r) => Math.abs(r));
  const curves = parseEdgeCurves(edgeCurves, 4);
  const modes = parseEdgeModes(edgeModes, 4);
  const scaleX = width / 100;
  const scaleY = height / 100;
  const bulgeScale = (scaleX + scaleY) / 2;
  const [tl, tr, br, bl] = radii.map((r) => (r < 0.15 ? 0 : r));
  const k = 0.5522847498;
  const segs = [];
  const P = (x, y) => [x * scaleX, y * scaleY];

  // One straight-or-deformed edge segment, outward normal n (local 0..100).
  const edge = (idx, a, b, n) => {
    const curve = curves[idx];
    if (Math.abs(curve) <= 0.15) {
      const [ex, ey] = P(b[0], b[1]);
      segs.push({ type: 'L', x: ex, y: ey });
      return;
    }
    const mx = (a[0] + b[0]) / 2;
    const my = (a[1] + b[1]) / 2;
    const bulge = curve * bulgeScale;
    const apex = [mx * scaleX + n[0] * bulge, my * scaleY + n[1] * bulge];
    if (modes[idx] === 'peak') {
      segs.push({ type: 'L', x: apex[0], y: apex[1] });
      const [ex, ey] = P(b[0], b[1]);
      segs.push({ type: 'L', x: ex, y: ey });
    } else {
      const [cx, cy] = [mx * scaleX + n[0] * bulge * 2, my * scaleY + n[1] * bulge * 2];
      const [ex, ey] = P(b[0], b[1]);
      segs.push({ type: 'Q', cx, cy, x: ex, y: ey });
    }
  };
  const corner = (r, entry, exit, t0, t3) => {
    if (r < 0.15) return;
    const [e0x, e0y] = P(entry[0], entry[1]);
    const [ex, ey] = P(exit[0], exit[1]);
    segs.push({
      type: 'C',
      c1x: e0x + t0[0] * r * k * scaleX,
      c1y: e0y + t0[1] * r * k * scaleY,
      c2x: ex - t3[0] * r * k * scaleX,
      c2y: ey - t3[1] * r * k * scaleY,
      x: ex,
      y: ey,
    });
  };

  // Start just after the top-left corner, walk clockwise.
  const [m0x, m0y] = P(tl, 0);
  segs.push({ type: 'M', x: m0x, y: m0y });
  edge(0, [tl, 0], [100 - tr, 0], [0, -1]);
  corner(tr, [100 - tr, 0], [100, tr], [1, 0], [0, 1]);
  edge(1, [100, tr], [100, 100 - br], [1, 0]);
  corner(br, [100, 100 - br], [100 - br, 100], [0, 1], [-1, 0]);
  edge(2, [100 - br, 100], [bl, 100], [0, 1]);
  corner(bl, [bl, 100], [0, 100 - bl], [-1, 0], [0, -1]);
  edge(3, [0, 100 - bl], [0, tl], [-1, 0]);
  corner(tl, [0, tl], [tl, 0], [0, -1], [1, 0]);
  return segs;
}

/** Serializes buildRectShapeSegments as an SVG path (0..100 box scaled). */
export function buildRectShapePathData(cornerRadii, edgeCurves, edgeModes, width = 100, height = 100) {
  const segs = buildRectShapeSegments(cornerRadii, edgeCurves, edgeModes, width, height);
  const f = (v) => v.toFixed(2);
  return segs
    .map((s) => {
      if (s.type === 'M') return `M ${f(s.x)} ${f(s.y)}`;
      if (s.type === 'L') return `L ${f(s.x)} ${f(s.y)}`;
      if (s.type === 'Q') return `Q ${f(s.cx)} ${f(s.cy)} ${f(s.x)} ${f(s.y)}`;
      return `C ${f(s.c1x)} ${f(s.c1y)} ${f(s.c2x)} ${f(s.c2y)} ${f(s.x)} ${f(s.y)}`;
    })
    .join(' ') + ' Z';
}

/**
 * Removes the expansion implied by negative ("en avant") corner radii to
 * recover the logical panel rectangle. Positive radii never expand the rect.
 */
export function resolveCornerShapeRect(rect, cornerRadii) {
  const [tl, tr, br, bl] = parseCornerRadii(cornerRadii);
  const leftExt = Math.max(0, -tl, -bl);
  const topExt = Math.max(0, -tl, -tr);
  const rightExt = Math.max(0, -tr, -br);
  const bottomExt = Math.max(0, -br, -bl);
  return {
    x: round1(rect.x + leftExt),
    y: round1(rect.y + topExt),
    w: round1(Math.max(8, rect.w - leftExt - rightExt)),
    h: round1(Math.max(8, rect.h - topExt - bottomExt)),
  };
}

/**
 * Grows a logical panel rectangle so negative ("en avant") rounded corners have
 * room to bulge outside the original edges.
 */
export function applyCornerShapeRect(baseRect, cornerRadii) {
  const [tl, tr, br, bl] = parseCornerRadii(cornerRadii);
  const leftExt = Math.max(0, -tl, -bl);
  const topExt = Math.max(0, -tl, -tr);
  const rightExt = Math.max(0, -tr, -br);
  const bottomExt = Math.max(0, -br, -bl);
  const x = round1(clamp(baseRect.x - leftExt, 0, 100));
  const y = round1(clamp(baseRect.y - topExt, 0, 100));
  const right = round1(clamp(baseRect.x + baseRect.w + rightExt, x + 8, 100));
  const bottom = round1(clamp(baseRect.y + baseRect.h + bottomExt, y + 8, 100));
  return { x, y, w: round1(right - x), h: round1(bottom - y) };
}

/**
 * Unified shape path builder used by the board and the export compositor.
 * Oblique polygons use their vertices; rectangles combine rounded corners
 * AND curved/peaked edges in one shape (an edge excroissance works on a
 * rounded panel too).
 */
export function buildPanelShapeSvgPathData(panel, width = 100, height = 100) {
  if (panel?.clipPolygon) {
    const verts = parsePolygonVertices(panel.clipPolygon);
    return buildPanelSvgPathData(
      verts,
      parseEdgeCurves(panel.edgeCurves, verts.length),
      width,
      height,
      parseEdgeModes(panel.edgeModes, verts.length),
      parseVertexRadii(panel.cornerRadii, verts.length)
    );
  }
  return buildRectShapePathData(panel?.cornerRadii, panel?.edgeCurves, panel?.edgeModes, width, height);
}

/**
 * Bounding-box overflow of the rendered shape outside the panel rectangle
 * (0..100 local coords), in percent of the panel size. Outward edge curves
 * ("excrescences") and peak apexes can push the shape beyond the rect; the
 * image must paint over that whole extent instead of leaving empty paper.
 * Corner radii never overflow here: forward radii grow the stored rect.
 */
export function computePanelShapeOverflow(panel, width = 100, height = 100) {
  const verts = parsePolygonVertices(panel?.clipPolygon);
  const scaleX = Math.max(1e-3, (Number(width) || 100) / 100);
  const scaleY = Math.max(1e-3, (Number(height) || 100) / 100);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const consider = (x, y) => {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  };
  for (const [vx, vy] of verts) consider(vx, vy);
  // Curves and peak apexes always affect the path: the combined rect builder
  // renders rounded corners and curved/peaked edges together, so an edge
  // excroissance overflows even on a rounded panel. Evaluated in target pixel
  // space then converted back to 0..100 local coords so wide/tall panels match.
  const curves = parseEdgeCurves(panel?.edgeCurves, verts.length);
  const modes = parseEdgeModes(panel?.edgeModes, verts.length);
  for (let i = 0; i < verts.length; i += 1) {
    if (Math.abs(curves[i]) <= 0.15) continue;
    const g = computeEdgeGeometry(verts[i], verts[(i + 1) % verts.length], curves[i], scaleX, scaleY);
    consider(g.hx / scaleX, g.hy / scaleY);
    if (modes[i] !== 'peak') {
      const denomX = g.x0 - 2 * g.cx + g.x1;
      if (Math.abs(denomX) > 1e-6) {
        const tx = (g.x0 - g.cx) / denomX;
        if (tx > 0 && tx < 1) {
          const mt = 1 - tx;
          consider(
            (mt * mt * g.x0 + 2 * mt * tx * g.cx + tx * tx * g.x1) / scaleX,
            (mt * mt * g.y0 + 2 * mt * tx * g.cy + tx * tx * g.y1) / scaleY
          );
        }
      }
      const denomY = g.y0 - 2 * g.cy + g.y1;
      if (Math.abs(denomY) > 1e-6) {
        const ty = (g.y0 - g.cy) / denomY;
        if (ty > 0 && ty < 1) {
          const mt = 1 - ty;
          consider(
            (mt * mt * g.x0 + 2 * mt * ty * g.cx + ty * ty * g.x1) / scaleX,
            (mt * mt * g.y0 + 2 * mt * ty * g.cy + ty * ty * g.y1) / scaleY
          );
        }
      }
    }
  }
  const f10 = (v) => Math.floor(v * 10) / 10;
  const c10 = (v) => Math.ceil(v * 10) / 10;
  const bMinX = Math.min(0, f10(minX));
  const bMinY = Math.min(0, f10(minY));
  const bMaxX = Math.max(100, c10(maxX));
  const bMaxY = Math.max(100, c10(maxY));
  return {
    minX: round1(bMinX),
    minY: round1(bMinY),
    maxX: round1(bMaxX),
    maxY: round1(bMaxY),
    left: round1(-bMinX) || 0,
    top: round1(-bMinY) || 0,
    right: round1(bMaxX - 100) || 0,
    bottom: round1(bMaxY - 100) || 0,
  };
}

/**
 * Computes the midpoint and quadratic Bezier control point for edge i -> (i+1)%n.
 * Outward normal for clockwise coordinates uses (+dy, -dx).
 * Control point is placed at M + n * (curve * 2) so the curve peak passes right through M + n * curve.
 */
export function computeEdgeGeometry(p0, p1, curveOffset = 0, scaleX = 1, scaleY = 1) {
  const x0 = p0[0] * scaleX;
  const y0 = p0[1] * scaleY;
  const x1 = p1[0] * scaleX;
  const y1 = p1[1] * scaleY;
  const mx = (x0 + x1) / 2;
  const my = (y0 + y1) / 2;
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len = Math.hypot(dx, dy) || 1;
  // Outward unit normal in screen coordinates (y-down, clockwise vertices)
  const nx = dy / len;
  const ny = -dx / len;
  const bulge = curveOffset * ((scaleX + scaleY) / 2);
  const hx = mx + nx * bulge;
  const hy = my + ny * bulge;
  const cx = mx + nx * bulge * 2;
  const cy = my + ny * bulge * 2;
  return { x0, y0, x1, y1, mx, my, hx, hy, cx, cy, nx, ny };
}

/**
 * Segment builder for oblique polygons: per-vertex inward corner rounding
 * (kappa bezier, like the rect builder) combined with per-edge curves/peaks
 * applied to the chords between the cut points. Segment scale matches
 * buildRectShapeSegments (same { type, x, y, ... } shape).
 */
export function buildPolygonShapeSegments(verts, edgeCurves, edgeModes, cornerRadii, width = 100, height = 100) {
  const n = verts.length;
  if (!verts || n < 3) return [];
  const curves = parseEdgeCurves(edgeCurves, n);
  const modes = parseEdgeModes(edgeModes, n);
  const radii = parseVertexRadii(cornerRadii, n);
  const scaleX = width / 100;
  const scaleY = height / 100;
  const k = 0.5522847498;
  const P = (v) => [v[0] * scaleX, v[1] * scaleY];

  // Cut distance of vertex i along its two adjacent edges (page units): the
  // radius follows the edge direction (r·scaleX on horizontal runs,
  // r·scaleY on vertical ones), clamped to half of each adjacent edge.
  const cutFor = (i) => {
    if (radii[i] < 0.15) return 0;
    const prev = verts[(i - 1 + n) % n];
    const cur = verts[i];
    const next = verts[(i + 1) % n];
    const inLen = Math.hypot((cur[0] - prev[0]) * scaleX, (cur[1] - prev[1]) * scaleY) || 1;
    const outLen = Math.hypot((next[0] - cur[0]) * scaleX, (next[1] - cur[1]) * scaleY) || 1;
    const dxp = (next[0] - cur[0]) * scaleX;
    const dyp = (next[1] - cur[1]) * scaleY;
    const outPageLen = Math.hypot(dxp, dyp) || 1;
    const dirScale = (Math.abs(dxp) / outPageLen) * scaleX + (Math.abs(dyp) / outPageLen) * scaleY;
    return Math.min(radii[i] * dirScale, inLen / 2, outLen / 2);
  };
  const along = (from, to, dist) => {
    const f = P(from);
    const t = P(to);
    const l = Math.hypot(t[0] - f[0], t[1] - f[1]) || 1;
    return [f[0] + ((t[0] - f[0]) * dist) / l, f[1] + ((t[1] - f[1]) * dist) / l];
  };

  const entry = new Array(n);
  const exit = new Array(n);
  for (let i = 0; i < n; i += 1) {
    const c = cutFor(i);
    if (c <= 0) {
      entry[i] = P(verts[i]);
      exit[i] = P(verts[i]);
    } else {
      entry[i] = along(verts[i], verts[(i - 1 + n) % n], c);
      exit[i] = along(verts[i], verts[(i + 1) % n], c);
    }
  }

  const segs = [];
  segs.push({ type: 'M', x: exit[0][0], y: exit[0][1] });
  for (let i = 0; i < n; i += 1) {
    const j = (i + 1) % n;
    const a = exit[i];
    const b = entry[j];
    // Deformed edge between the cut points (same bulge model as rects).
    const curve = curves[i];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = Math.hypot(dx, dy) || 1;
    const nx = dy / len;
    const ny = -dx / len;
    const bulge = curve * ((scaleX + scaleY) / 2);
    if (Math.abs(curve) > 0.15) {
      const apex = [a[0] + dx / 2 + nx * bulge, a[1] + dy / 2 + ny * bulge];
      if (modes[i] === 'peak') {
        segs.push({ type: 'L', x: apex[0], y: apex[1] });
        segs.push({ type: 'L', x: b[0], y: b[1] });
      } else {
        segs.push({
          type: 'Q',
          cx: a[0] + dx / 2 + nx * bulge * 2,
          cy: a[1] + dy / 2 + ny * bulge * 2,
          x: b[0],
          y: b[1],
        });
      }
    } else {
      segs.push({ type: 'L', x: b[0], y: b[1] });
    }
    // Rounded corner at j (inward cut): tangent in = toward the corner along
    // the incoming edge; tangent out = away from the corner along the next.
    if (cutFor(j) > 0) {
      const inDir = [P(verts[j])[0] - a[0], P(verts[j])[1] - a[1]];
      const inLen = Math.hypot(inDir[0], inDir[1]) || 1;
      const outDir = [exit[j][0] - entry[j][0], exit[j][1] - entry[j][1]];
      const outLen = Math.hypot(outDir[0], outDir[1]) || 1;
      segs.push({
        type: 'C',
        c1x: b[0] + (inDir[0] / inLen) * cutFor(j) * k,
        c1y: b[1] + (inDir[1] / inLen) * cutFor(j) * k,
        c2x: entry[j][0] + (outDir[0] / outLen) * cutFor(j) * k,
        c2y: entry[j][1] + (outDir[1] / outLen) * cutFor(j) * k,
        x: exit[j][0],
        y: exit[j][1],
      });
    }
  }
  return segs;
}

export function buildPanelSvgPathData(vertices, edgeCurves, width = 100, height = 100, edgeModes = null, cornerRadii = null) {
  const segs = buildPolygonShapeSegments(vertices, edgeCurves, edgeModes, cornerRadii, width, height);
  const f = (v) => v.toFixed(2);
  return (
    segs
      .map((s) => {
        if (s.type === 'M') return `M ${f(s.x)} ${f(s.y)}`;
        if (s.type === 'L') return `L ${f(s.x)} ${f(s.y)}`;
        if (s.type === 'Q') return `Q ${f(s.cx)} ${f(s.cy)} ${f(s.x)} ${f(s.y)}`;
        return `C ${f(s.c1x)} ${f(s.c1y)} ${f(s.c2x)} ${f(s.c2y)} ${f(s.x)} ${f(s.y)}`;
      })
      .join(' ') + ' Z'
  );
}

export function pointInPolygon(px, py, polygon) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i][0];
    const yi = polygon[i][1];
    const xj = polygon[j][0];
    const yj = polygon[j][1];
    const intersect =
      yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi || 1e-9) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function findPanelAtPoint(xPct, yPct, panels) {
  for (const p of panels) {
    if (xPct < p.x || xPct > p.x + p.w || yPct < p.y || yPct > p.y + p.h) {
      continue;
    }
    if (p.clipPolygon) {
      const localX = ((xPct - p.x) / Math.max(0.1, p.w)) * 100;
      const localY = ((yPct - p.y) / Math.max(0.1, p.h)) * 100;
      const verts = parsePolygonVertices(p.clipPolygon);
      if (!pointInPolygon(localX, localY, verts)) {
        continue;
      }
    }
    return p;
  }
  return null;
}

/**
 * Adapts adjacent ("collées") panels when one panel is resized, enforcing the
 * single canonical fixed gap (gapPct, same value in all four directions).
 * Rule ("s'adapte au plus grand"):
 * If two panels share an edge against one larger neighbor, shrinking one of the two
 * does NOT pull/affect the larger neighbor because the neighbor stays aligned to the
 * maximum extent of all panels sharing that boundary.
 * Propagation: the adapted set is NOT limited to panels overlapping the resized
 * panel. Recruitment chains along the whole moved boundary line, so an entire
 * gutter line follows the edge (p2 -> p5 -> p6 in a 3x2 grid). Panels beyond
 * the line never move, because adaptation keeps each panel's far edge fixed.
 */
export function computeAdjacentPanelsOnResize(
  panels,
  resizedPanelId,
  oldRect,
  newRect,
  { fixedGap = true, gapPct = FIXED_GAP_PCT, minSize = 8, maxGap = 6.5 } = {}
) {
  if (!fixedGap) return [];

  // Single canonical gap for every panel and every direction (east/west/
  // south/north): never the spacing this pair happens to have right now.
  const GAP = resolveFixedGapPct(gapPct);
  const detectMax = Math.max(maxGap, GAP + 1.5);

  const updates = new Map();
  const getCurrent = (p) => updates.get(p.id) || { x: p.x, y: p.y, w: p.w, h: p.h };

  const overlap1D = (a1, a2, b1, b2) => Math.min(a2, b2) - Math.max(a1, b1) > 1.5;

  // Recruits every panel to adapt for one moved edge. Seeds are the panels
  // directly facing the resized panel (near edge within detectMax of the moved
  // edge AND perpendicular overlap with it). The boundary's perpendicular span
  // then grows by chaining panels sitting on the same line whose extent lies
  // within one canonical gap of it, so panels aligned with an adapting
  // neighbor follow too (in a 3x2 grid, stretching p1's east edge moves
  // p2 AND the whole right column p5, p6). Only the far side of the line is
  // recruited: adaptation keeps far edges fixed, so one pass is enough.
  const recruitLinePanels = (gapToMovedEdge, perpExtent, seedExtent) => {
    const isOnLine = (b) => {
      const gap = gapToMovedEdge(b);
      // Negative gaps (the panel already overlaps the moved edge) stay within
      // the band too: expanding then pushes the intruding panel back out to
      // the canonical gap instead of freezing the overlap forever.
      return gap >= -detectMax && gap <= detectMax;
    };
    const recruited = [];
    const recruitedIds = new Set();
    const span = { lo: Infinity, hi: -Infinity };
    const addPanel = (b) => {
      recruited.push(b);
      recruitedIds.add(b.id);
      const [plo, phi] = perpExtent(b);
      span.lo = Math.min(span.lo, plo);
      span.hi = Math.max(span.hi, phi);
    };
    for (const b of panels) {
      if (b.id === resizedPanelId || !isOnLine(b)) continue;
      const [plo, phi] = perpExtent(b);
      if (overlap1D(seedExtent[0], seedExtent[1], plo, phi)) addPanel(b);
    }
    let added = true;
    while (added) {
      added = false;
      for (const b of panels) {
        if (b.id === resizedPanelId || recruitedIds.has(b.id) || !isOnLine(b)) continue;
        const [plo, phi] = perpExtent(b);
        const distance = Math.max(0, Math.max(span.lo, plo) - Math.min(span.hi, phi));
        if (distance <= GAP + 1.5) {
          addPanel(b);
          added = true;
        }
      }
    }
    return recruited;
  };

  const oldRight = oldRect.x + oldRect.w;
  const newRight = newRect.x + newRect.w;
  const oldBottom = oldRect.y + oldRect.h;
  const newBottom = newRect.y + newRect.h;

  // 1. East edge moved (oldRight -> newRight)
  if (Math.abs(newRight - oldRight) > 0.05) {
    const rightNeighbors = recruitLinePanels(
      (b) => b.x - oldRight,
      (b) => [b.y, b.y + b.h],
      [oldRect.y, oldBottom]
    );

    for (const b of rightNeighbors) {
      const curB = getCurrent(b);
      const leftSiblings = panels.filter((s) => {
        if (s.id === b.id) return false;
        const sRight = s.x + s.w;
        return (
          Math.abs(b.x - sRight - GAP) <= 1.5 &&
          overlap1D(b.y, b.y + b.h, s.y, s.y + s.h)
        );
      });
      const maxExtent = leftSiblings.reduce((acc, s) => {
        const edge = s.id === resizedPanelId ? newRight : s.x + s.w;
        return Math.max(acc, edge);
      }, newRight);

      const targetX = clamp(round1(maxExtent + GAP), 0, b.x + b.w - minSize);
      const targetW = round1(b.x + b.w - targetX);
      if (Math.abs(targetX - curB.x) > 0.05 || Math.abs(targetW - curB.w) > 0.05) {
        updates.set(b.id, { ...curB, x: targetX, w: Math.max(minSize, targetW) });
      }
    }
  }

  // 2. West edge moved (oldRect.x -> newRect.x)
  if (Math.abs(newRect.x - oldRect.x) > 0.05) {
    const leftNeighbors = recruitLinePanels(
      (b) => oldRect.x - (b.x + b.w),
      (b) => [b.y, b.y + b.h],
      [oldRect.y, oldBottom]
    );

    for (const b of leftNeighbors) {
      const curB = getCurrent(b);
      const bRight = b.x + b.w;
      const rightSiblings = panels.filter((s) => {
        if (s.id === b.id) return false;
        return (
          Math.abs(s.x - bRight - GAP) <= 1.5 &&
          overlap1D(b.y, b.y + b.h, s.y, s.y + s.h)
        );
      });
      const minExtent = rightSiblings.reduce((acc, s) => {
        const edge = s.id === resizedPanelId ? newRect.x : s.x;
        return Math.min(acc, edge);
      }, newRect.x);

      const targetRight = clamp(round1(minExtent - GAP), b.x + minSize, 100);
      const targetW = round1(targetRight - b.x);
      if (Math.abs(targetW - curB.w) > 0.05) {
        updates.set(b.id, { ...curB, w: Math.max(minSize, targetW) });
      }
    }
  }

  // 3. South edge moved (oldBottom -> newBottom)
  if (Math.abs(newBottom - oldBottom) > 0.05) {
    const bottomNeighbors = recruitLinePanels(
      (b) => b.y - oldBottom,
      (b) => [b.x, b.x + b.w],
      [oldRect.x, oldRight]
    );

    for (const b of bottomNeighbors) {
      const curB = getCurrent(b);
      const topSiblings = panels.filter((s) => {
        if (s.id === b.id) return false;
        const sBottom = s.y + s.h;
        return (
          Math.abs(b.y - sBottom - GAP) <= 1.5 &&
          overlap1D(b.x, b.x + b.w, s.x, s.x + s.w)
        );
      });
      const maxExtent = topSiblings.reduce((acc, s) => {
        const edge = s.id === resizedPanelId ? newBottom : s.y + s.h;
        return Math.max(acc, edge);
      }, newBottom);

      const targetY = clamp(round1(maxExtent + GAP), 0, b.y + b.h - minSize);
      const targetH = round1(b.y + b.h - targetY);
      if (Math.abs(targetY - curB.y) > 0.05 || Math.abs(targetH - curB.h) > 0.05) {
        updates.set(b.id, { ...curB, y: targetY, h: Math.max(minSize, targetH) });
      }
    }
  }

  // 4. North edge moved (oldRect.y -> newRect.y)
  if (Math.abs(newRect.y - oldRect.y) > 0.05) {
    const topNeighbors = recruitLinePanels(
      (b) => oldRect.y - (b.y + b.h),
      (b) => [b.x, b.x + b.w],
      [oldRect.x, oldRight]
    );

    for (const b of topNeighbors) {
      const curB = getCurrent(b);
      const bBottom = b.y + b.h;
      const bottomSiblings = panels.filter((s) => {
        if (s.id === b.id) return false;
        return (
          Math.abs(s.y - bBottom - GAP) <= 1.5 &&
          overlap1D(b.x, b.x + b.w, s.x, s.x + s.w)
        );
      });
      const minExtent = bottomSiblings.reduce((acc, s) => {
        const edge = s.id === resizedPanelId ? newRect.y : s.y;
        return Math.min(acc, edge);
      }, newRect.y);

      const targetBottom = clamp(round1(minExtent - GAP), b.y + minSize, 100);
      const targetH = round1(targetBottom - b.y);
      if (Math.abs(targetH - curB.h) > 0.05) {
        updates.set(b.id, { ...curB, h: Math.max(minSize, targetH) });
      }
    }
  }

  return Array.from(updates.entries()).map(([id, patch]) => ({ id, patch }));
}

/**
 * Adapts an adjacent oblique sibling panel when vertices or edge curves change
 * on an oblique/diagonal panel (e.g. diagonal split sharing a bounding box).
 */
export function computeObliqueSiblingAdaptation(
  panels,
  editedPanelId,
  oldVertices,
  newVertices,
  newCurves,
  { fixedGap = true, edgeModes = null } = {}
) {
  if (!fixedGap) return [];
  const edited = panels.find((p) => p.id === editedPanelId);
  if (!edited) return [];

  const siblings = panels.filter(
    (b) =>
      b.id !== editedPanelId &&
      Math.abs(b.x - edited.x) < 2 &&
      Math.abs(b.y - edited.y) < 2 &&
      Math.abs(b.w - edited.w) < 2 &&
      Math.abs(b.h - edited.h) < 2 &&
      b.clipPolygon
  );

  const updates = [];
  for (const sib of siblings) {
    const sibVerts = parsePolygonVertices(sib.clipPolygon);
    const sibCurves = parseEdgeCurves(sib.edgeCurves, sibVerts.length);
    const nextSibVerts = sibVerts.map((v) => [...v]);
    let changed = false;

    // Pair each moved vertex on `edited` with the closest opposing cut vertex on `sib`
    for (let i = 0; i < Math.min(oldVertices.length, newVertices.length); i += 1) {
      const dx = newVertices[i][0] - oldVertices[i][0];
      const dy = newVertices[i][1] - oldVertices[i][1];
      if (Math.abs(dx) < 0.05 && Math.abs(dy) < 0.05) continue;

      let bestIdx = -1;
      let bestDist = 24;
      for (let j = 0; j < sibVerts.length; j += 1) {
        const dist = Math.hypot(sibVerts[j][0] - oldVertices[i][0], sibVerts[j][1] - oldVertices[i][1]);
        if (dist < bestDist) {
          bestDist = dist;
          bestIdx = j;
        }
      }
      if (bestIdx !== -1) {
        nextSibVerts[bestIdx] = [
          round1(clamp(sibVerts[bestIdx][0] + dx, 0, 100)),
          round1(clamp(sibVerts[bestIdx][1] + dy, 0, 100)),
        ];
        changed = true;
      }
    }

    // Mirror curve on the opposing diagonal cut edge (longest interior diagonal edge)
    const sibModes = parseEdgeModes(sib.edgeModes, sibVerts.length);
    let modeChanged = false;
    if (Array.isArray(newCurves) && newCurves.length >= 3 && sibVerts.length >= 3) {
      const editedDiagIdx = findLongestInteriorEdgeIndex(newVertices);
      const sibDiagIdx = findLongestInteriorEdgeIndex(sibVerts);
      if (editedDiagIdx !== -1 && sibDiagIdx !== -1) {
        // Two panels face opposite directions across the diagonal, so matching bulge is positive on both or inverted depending on winding.
        // Specifically, both triangles are clockwise: top-left edge goes (100,0)->(0,92) [outward = bottom-right],
        // bottom-right edge goes (0,100)->(100,8) [outward = top-left]. So to stay parallel, sibling curve = -editedCurve!
        const mirrored = round1(-newCurves[editedDiagIdx]);
        if (Math.abs(sibCurves[sibDiagIdx] - mirrored) > 0.1) {
          sibCurves[sibDiagIdx] = mirrored;
          changed = true;
        }
        // The shared edge must deform the same way on both sides ("droit" stays "droit").
        if (edgeModes) {
          const modes = parseEdgeModes(edgeModes, newVertices.length);
          if (sibModes[sibDiagIdx] !== modes[editedDiagIdx]) {
            sibModes[sibDiagIdx] = modes[editedDiagIdx];
            modeChanged = true;
            changed = true;
          }
        }
      }
    }

    if (changed) {
      updates.push({
        id: sib.id,
        patch: {
          clipPolygon: formatPolygonVertices(nextSibVerts),
          edgeCurves: JSON.stringify(sibCurves),
          ...(modeChanged || edgeModes ? { edgeModes: JSON.stringify(sibModes) } : {}),
        },
      });
    }
  }

  return updates;
}

function findLongestInteriorEdgeIndex(vertices) {
  let bestIdx = -1;
  let bestLen = -1;
  for (let i = 0; i < vertices.length; i += 1) {
    const a = vertices[i];
    const b = vertices[(i + 1) % vertices.length];
    const isOuterAxis =
      (Math.abs(a[0] - b[0]) < 1 && (a[0] < 1 || a[0] > 99)) ||
      (Math.abs(a[1] - b[1]) < 1 && (a[1] < 1 || a[1] > 99));
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (!isOuterAxis && len > bestLen) {
      bestLen = len;
      bestIdx = i;
    }
  }
  return bestIdx;
}

export function findObliqueEdgeIndex(vertices) {
  return findLongestInteriorEdgeIndex(vertices);
}

/** Raw edge angle in degrees, normalized to 0..180 (screen coordinates, y-down). */
export function getEdgeAngleDeg(vertices, edgeIndex) {
  if (!Array.isArray(vertices) || vertices.length < 2) return 0;
  const a = vertices[edgeIndex];
  const b = vertices[(edgeIndex + 1) % vertices.length];
  if (!a || !b) return 0;
  const deg = (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
  return ((deg % 180) + 180) % 180;
}

/** Inclination relative to horizontal, always between 0 and 90 degrees. */
export function getInclinationDeg(vertices, edgeIndex) {
  const angle = getEdgeAngleDeg(vertices, edgeIndex);
  return angle > 90 ? 180 - angle : angle;
}

export function snapAngleTo45(angle, threshold = 4) {
  const normalized = ((Number(angle) % 180) + 180) % 180;
  const snapped = Math.round(normalized / 45) * 45;
  return Math.abs(normalized - snapped) <= threshold ? snapped : normalized;
}

/**
 * Snaps one vertex so its longest adjacent edge lands on a 45° step when close
 * enough. Used while dragging oblique vertices on the board.
 */
export function snapVertexAngleTo45(vertices, vertexIndex, threshold = 4) {
  if (!Array.isArray(vertices) || vertices.length < 3) return vertices;
  const n = vertices.length;
  if (vertexIndex < 0 || vertexIndex >= n) return vertices;

  const candidates = [];
  const consider = (otherIndex) => {
    const other = vertices[otherIndex];
    const moved = vertices[vertexIndex];
    const len = Math.hypot(moved[0] - other[0], moved[1] - other[1]);
    if (len < 4) return;
    const angle = getEdgeAngleDeg([other, moved], 0);
    let snapped = Math.round(angle / 45) * 45;
    if (snapped >= 180) snapped = 180;
    if (Math.abs(angle - snapped) < 0.05 || Math.abs(angle - snapped) > threshold) return;
    const theta = (snapped * Math.PI) / 180;
    const x = other[0] + Math.cos(theta) * len;
    const y = other[1] + Math.sin(theta) * len;
    if (x < -0.5 || x > 100.5 || y < -0.5 || y > 100.5) return;
    candidates.push({ len, x: clamp(x, 0, 100), y: clamp(y, 0, 100) });
  };

  consider((vertexIndex - 1 + n) % n);
  consider((vertexIndex + 1) % n);
  if (candidates.length === 0) return vertices;

  candidates.sort((a, b) => b.len - a.len);
  const best = candidates[0];
  const out = vertices.map((v) => [...v]);
  out[vertexIndex] = [round1(best.x), round1(best.y)];
  return out;
}

/**
 * Moves the cut edge of an oblique panel to a chosen inclination while keeping
 * its midpoint inside the panel bounding box. Endpoints are reprojected onto
 * the panel border so the polygon stays valid.
 */
export function setEdgeInclinationDeg(vertices, edgeIndex, inclinationDeg) {
  if (!Array.isArray(vertices) || vertices.length < 3) return vertices;
  const p0 = vertices[edgeIndex];
  const p1 = vertices[(edgeIndex + 1) % vertices.length];
  if (!p0 || !p1) return vertices;

  const originalAngle = getEdgeAngleDeg(vertices, edgeIndex);
  const inclination = clamp(Number(inclinationDeg) || 0, 0, 90);
  const targetAngle = originalAngle > 90 ? 180 - inclination : inclination;
  const theta = (targetAngle * Math.PI) / 180;
  const dir = [Math.cos(theta), Math.sin(theta)];
  const mx = (p0[0] + p1[0]) / 2;
  const my = (p0[1] + p1[1]) / 2;

  const candidates = [];
  const addCandidate = (t) => {
    if (!Number.isFinite(t)) return;
    const x = mx + dir[0] * t;
    const y = my + dir[1] * t;
    if (x < -0.01 || x > 100.01 || y < -0.01 || y > 100.01) return;
    candidates.push({ t, x: clamp(x, 0, 100), y: clamp(y, 0, 100) });
  };

  if (Math.abs(dir[0]) > 1e-6) {
    addCandidate((0 - mx) / dir[0]);
    addCandidate((100 - mx) / dir[0]);
  }
  if (Math.abs(dir[1]) > 1e-6) {
    addCandidate((0 - my) / dir[1]);
    addCandidate((100 - my) / dir[1]);
  }
  if (candidates.length < 2) return vertices;

  candidates.sort((a, b) => a.t - b.t);
  const first = candidates[0];
  const last = candidates[candidates.length - 1];
  const t0 = (p0[0] - mx) * dir[0] + (p0[1] - my) * dir[1];
  const t1 = (p1[0] - mx) * dir[0] + (p1[1] - my) * dir[1];
  const endA = t0 <= t1 ? first : last;
  const endB = t0 <= t1 ? last : first;

  vertices[edgeIndex] = [round1(endA.x), round1(endA.y)];
  vertices[(edgeIndex + 1) % vertices.length] = [round1(endB.x), round1(endB.y)];
  return vertices;
}

/**
 * Classifies a polygon as "box-derived" (one of our excroissance conversions
 * of a plain rectangle): every vertex is an exact box corner except one
 * contiguous run carried by a single side, whose vertices are
 * - displaced corners (the tangential coordinate of the corner is kept),
 * - on-line breakpoints (still on the converted side's line — the profile's
 *   chord-end knots, where the flat meets the slope),
 * - at most one off-line vertex (the profile's apex).
 * Returns the collapsed 4-corner state (verts + per-vertex radii picked from
 * the surviving corner vertices) or null when the polygon is hand-drawn.
 * dirAxis: 'h' when the converted side is horizontal (top/bottom), 'v' for
 * left/right sides.
 */
function collapseBoxDerivedPoly(sibVerts, sibRadii, dirAxis, opts = {}) {
  const { keepTest = null, curves = null, modes = null } = opts;
  const n = sibVerts.length;
  const CORNERS = [
    [0, 0],
    [100, 0],
    [100, 100],
    [0, 100],
  ];
  const tang = dirAxis === 'h' ? 0 : 1; // tangential coordinate on the facing side
  const perp = 1 - tang;
  const isCorner = (v) => CORNERS.find((c) => Math.abs(v[0] - c[0]) <= 0.6 && Math.abs(v[1] - c[1]) <= 0.6) || null;
  const marks = sibVerts.map(isCorner);
  const run = [];
  marks.forEach((m, i) => {
    if (!m) run.push(i);
  });
  if (run.length === 0) {
    return {
      verts: sibVerts.map((v) => [v[0], v[1]]),
      radii: sibRadii.slice(0, 4),
      curves: curves ? curves.slice() : [0, 0, 0, 0],
      modes: modes ? modes.slice() : ['curve', 'curve', 'curve', 'curve'],
      dropIndices: [],
      partial: false,
    };
  }
  if (run.length > 5 || run.length === n) return null;
  // Contiguity within the run in cyclic vertex order:
  // Top/right/bottom conversions always stay linearly contiguous in vertex
  // index order. Only a left-edge conversion (cand.idx === n - 1, dirAxis === 'v')
  // wraps around from vertex n-1 to vertex 0. Reject wrap-around runs on 'h'
  // so chamfered oblique corners like '10 0, 100 0, 100 100, 0 100, 0 10'
  // stay hand-drawn polygons instead of false-collapsing.
  let cyclicGaps = 0;
  let linearGaps = 0;
  for (let k = 0; k < run.length; k += 1) {
    if (k + 1 < run.length && run[k + 1] !== run[k] + 1) linearGaps += 1;
    if ((run[k] + 1) % n !== run[(k + 1) % run.length]) cyclicGaps += 1;
  }
  if (cyclicGaps > 1) return null;
  const wrappedLeftEdge = linearGaps > 0;
  if (wrappedLeftEdge && !(dirAxis === 'v' && run.includes(0) && run.includes(n - 1))) {
    return null;
  }
  // Knots outside the source chord's span belong to another deformation that
  // shares this side: they are kept and the collapse only clears the in-span
  // portion (the re-follow then composes with the preserved knots).
  const dropped = keepTest ? run.filter((i) => !keepTest(sibVerts[i])) : run.slice();
  if (dropped.length === 0) return null; // rien à effondrer dans l'envergure
  let onLine = 0;
  let offLine = 0;
  let lineSide = null; // perpendicular coordinate (0 or 100) of the converted side's line
  for (const i of dropped) {
    const v = sibVerts[i];
    const atEnd = Math.abs(v[tang]) <= 0.6 || Math.abs(v[tang] - 100) <= 0.6;
    if (atEnd) continue;
    const p = v[perp];
    if (Math.abs(p) <= 0.6 || Math.abs(p - 100) <= 0.6) {
      const side = p < 50 ? 0 : 100;
      if (lineSide === null) lineSide = side;
      else if (lineSide !== side) return null;
      onLine += 1;
    } else {
      offLine += 1;
    }
  }
  if (onLine > 2 || offLine > 1) return null;
  // Rebuild the vertex run: full collapse re-derives the 4 plain corners
  // (displaced corners re-collapse, knots and apex dropped); a partial
  // collapse keeps every vertex outside the span, in cyclic order, with its
  // own radius, and flattens only the merged boundary edge (the re-follow
  // re-covers it with the translated profile).
  if (dropped.length === run.length) {
    const collapsed = [];
    const radii = [0, 0, 0, 0];
    const polyIdxOfCorner = [-1, -1, -1, -1];
    for (let i = 0; i < n; i += 1) {
      if (run.includes(i)) continue;
      const c = marks[i];
      const ci = CORNERS.indexOf(c);
      collapsed.push(ci);
      radii[ci] = sibRadii[i] ?? 0;
      polyIdxOfCorner[ci] = i;
    }
    if (collapsed.length !== [...new Set(collapsed)].length || collapsed.length < 2) return null;
    if (collapsed.length === 2) {
      const missing = [0, 1, 2, 3].filter((ci) => !collapsed.includes(ci));
      if (Math.abs(CORNERS[missing[0]][perp] - CORNERS[missing[1]][perp]) > 1) return null;
      const expectedSide = CORNERS[missing[0]][perp] < 50 ? 0 : 100;
      if (wrappedLeftEdge && expectedSide !== 0) return null;
      const endVertices = run.filter(
        (i) => Math.abs(sibVerts[i][tang]) <= 0.6 || Math.abs(sibVerts[i][tang] - 100) <= 0.6
      );
      if (endVertices.length === 0) return null;
      for (const i of endVertices) {
        if ((sibVerts[i][perp] < 50 ? 0 : 100) !== expectedSide) return null;
      }
    } else if (wrappedLeftEdge && lineSide !== null && lineSide !== 0) {
      return null;
    }
    const verts = CORNERS.map((c) => [c[0], c[1]]);
    // Les côtés non reconstruits reportent la courbe et le mode de l'arête du
    // poly qui part du coin correspondant (le V en mode peak d'une autre
    // déformation survit à la ré-application) ; le côté converti — le coin
    // avalé par la série — repart à plat et est re-dérivé par la chaîne.
    const outCurves = [0, 0, 0, 0];
    const outModes = ['curve', 'curve', 'curve', 'curve'];
    for (let ci = 0; ci < 4; ci += 1) {
      const pi = polyIdxOfCorner[ci];
      if (pi < 0) continue;
      outCurves[ci] = curves ? curves[pi] ?? 0 : 0;
      outModes[ci] = modes ? modes[pi] ?? 'curve' : 'curve';
    }
    return {
      verts,
      radii,
      curves: outCurves,
      modes: outModes,
      dropIndices: run,
      partial: false,
    };
  }
  const keptIdx = [];
  for (let i = 0; i < n; i += 1) {
    if (!dropped.includes(i)) keptIdx.push(i);
  }
  const verts = keptIdx.map((i) => [sibVerts[i][0], sibVerts[i][1]]);
  const radii = keptIdx.map((i) => sibRadii[i] ?? 0);
  const outCurves = [];
  const outModes = [];
  for (let k = 0; k < keptIdx.length; k += 1) {
    const i = keptIdx[k];
    const j = keptIdx[(k + 1) % keptIdx.length];
    if (j === (i + 1) % n) {
      outCurves.push(curves ? curves[i] ?? 0 : 0);
      outModes.push(modes ? modes[i] ?? 'curve' : 'curve');
    } else {
      outCurves.push(0); // arête fusionnée à cheval sur l'envergure : re-couverte
      outModes.push('curve');
    }
  }
  return { verts, radii, curves: outCurves, modes: outModes, dropIndices: dropped, partial: true };
}

/**
 * Adapts sibling panels when curves or corner rounding change — the same
 * "shared edge corresponds" rule as the oblique diagonals. Curves on a shared
 * edge are mirrored (opposite local normals) so the gutter keeps a continuous
 * shape, and mode "peak" follows the curve. Siblings can be plain rectangles
 * OR oblique polygons: a polygon sibling receives the mirror on the edge that
 * faces back toward the edited panel (nearest midpoint wins). Shared corners
 * are mirrored too (rect siblings only):
 * - a forward (negative) radius bulges into the sibling, so the sibling cuts
 *   that corner by the same amount to keep the gutter thickness even ;
 * - an inward (positive) radius cuts the edited corner, and the sibling gets
 *   the same cut so both panels deform to correspond ("u" against "u").
 * In both cases the sibling ends up with |radius| on the matching corner.
 * Set mirrorEdges to false for corner-only gestures, so a sibling's own edge
 * curves and modes are left untouched instead of being erased.
 */
export function computeRectShapeSiblingAdaptation(
  panels,
  editedPanelId,
  newCurves,
  newCornerRadii,
  {
    fixedGap = true,
    gapPct = FIXED_GAP_PCT,
    maxGap = 6.5,
    edgeModes = null,
    mirrorEdges = true,
    prevCurves = null,
    pageWidth = 100,
    pageHeight = 100,
  } = {}
) {
  if (!fixedGap) return [];
  const sxPage = Math.max(1, Number(pageWidth) || 100) / 100;
  const syPage = Math.max(1, Number(pageHeight) || 100) / 100;
  const avgPageScale = (sxPage + syPage) / 2;
  const detectMax = Math.max(maxGap, resolveFixedGapPct(gapPct) + 1.5);
  const edited = panels.find((p) => p.id === editedPanelId);
  if (!edited) return [];

  const updates = new Map();
  const overlap = (a1, a2, b1, b2) => Math.min(a2, b2) - Math.max(a1, b1) > 1.5;
  const right = edited.x + edited.w;
  const bottom = edited.y + edited.h;

  const getCurrent = (b, count = 4, perVertexRadii = false) => {
    if (!updates.has(b.id)) {
      updates.set(b.id, {
        id: b.id,
        edgeCurves: parseEdgeCurves(b.edgeCurves, count),
        edgeModes: parseEdgeModes(b.edgeModes, count),
        cornerRadii: perVertexRadii ? parseVertexRadii(b.cornerRadii, count) : parseCornerRadii(b.cornerRadii),
        perVertexRadii,
        changed: false,
      });
    }
    return updates.get(b.id);
  };

  const setCurve = (entry, idx, value) => {
    if (Math.abs(entry.edgeCurves[idx] - value) > 0.05) {
      entry.edgeCurves[idx] = round1(value);
      entry.changed = true;
    }
  };
  const setCorner = (entry, idx, value) => {
    if (Math.abs(entry.cornerRadii[idx] - value) > 0.05) {
      entry.cornerRadii[idx] = round1(value);
      entry.changed = true;
    }
  };
  const setMode = (entry, idx, value) => {
    if (entry.edgeModes[idx] !== value) {
      entry.edgeModes[idx] = value;
      entry.changed = true;
    }
  };
  // A corner shared with a sibling must "correspond": whatever the sign of the
  // edited radius, the sibling takes the same magnitude as an inward cut
  // (negative = forward bulge into the sibling, positive = inward cut of the
  // edited panel). |r| on the sibling covers both cases.
  const mirrorCorner = (radius) => Math.abs(round1(radius));

  // The edited panel's own edges (rect = the four cardinal edges; polygon =
  // its vertices) with outward normals, so each direction maps onto the edge
  // that actually faces it.
  const verts = parsePolygonVertices(edited.clipPolygon);
  const curves = parseEdgeCurves(newCurves, verts.length);
  const modes = parseEdgeModes(edgeModes ?? edited.edgeModes, verts.length);
  const radii = parseCornerRadii(newCornerRadii);
  const editedIsPoly = Boolean(edited.clipPolygon);

  const edgeNormal = (p0, p1) => {
    const dx = p1[0] - p0[0];
    const dy = p1[1] - p0[1];
    const len = Math.hypot(dx, dy) || 1;
    return [dy / len, -dx / len];
  };

  // Isotropic pixel-space geometry of one edge: endpoints, outward unit
  // normal, and the pixel depth per curve unit. Working in (pageWidth,
  // pageHeight) pixel space keeps the perpendicular gutter thickness identical
  // across flat, slope, shoulder and apex even on non-square pages (A4, manga).
  const isoPoint = (panel, v) => [
    (panel.x + (v[0] * panel.w) / 100) * sxPage,
    (panel.y + (v[1] * panel.h) / 100) * syPage,
  ];
  const pageEdge = (panel, p0, p1) => {
    const pp0 = isoPoint(panel, p0);
    const pp1 = isoPoint(panel, p1);
    const dx = pp1[0] - pp0[0];
    const dy = pp1[1] - pp0[1];
    const len = Math.hypot(dx, dy) || 1;
    return {
      p0: pp0,
      p1: pp1,
      mid: [(pp0[0] + pp1[0]) / 2, (pp0[1] + pp1[1]) / 2],
      n: [dy / len, -dx / len],
      bulgeScale: ((panel.w * sxPage) / 100 + (panel.h * syPage) / 100) / 2,
    };
  };
  const RECT_EDGE_VERTS = [
    [
      [0, 0],
      [100, 0],
    ],
    [
      [100, 0],
      [100, 100],
    ],
    [
      [100, 100],
      [0, 100],
    ],
    [
      [0, 100],
      [0, 0],
    ],
  ];

  // The edited edge facing one cardinal direction: exact for rectangles,
  // dominant normal (longest edge wins ties) for polygons.
  const facingEdge = (dir) => {
    let best = -1;
    let bestDot = 0.5;
    let bestLen = -1;
    for (let i = 0; i < verts.length; i += 1) {
      const n = edgeNormal(verts[i], verts[(i + 1) % verts.length]);
      const dot = n[0] * dir[0] + n[1] * dir[1];
      if (dot < bestDot) continue;
      const len = Math.hypot(verts[(i + 1) % verts.length][0] - verts[i][0], verts[(i + 1) % verts.length][1] - verts[i][1]);
      if (dot > bestDot + 1e-9 || len > bestLen) {
        best = i;
        bestDot = Math.max(bestDot, dot);
        bestLen = len;
      }
    }
    return best;
  };

  // Directions: outward normal, band gap test of a sibling on that side,
  // perpendicular overlap, and the sibling rect edge facing back. Corner
  // mirrors per direction: [sibling corner idx, edited radii idx].
  const DIRS = [
    {
      n: [1, 0],
      gap: (b) => b.x - right,
      perp: (b) => overlap(edited.y, bottom, b.y, b.y + b.h),
      rectEdge: 3,
      corridor: (b) =>
        corridorClear(b, right, b.x, Math.max(edited.y, b.y), Math.min(bottom, b.y + b.h)),
      corners: [
        [0, 1],
        [3, 2],
      ],
    },
    {
      n: [-1, 0],
      gap: (b) => edited.x - (b.x + b.w),
      perp: (b) => overlap(edited.y, bottom, b.y, b.y + b.h),
      rectEdge: 1,
      corridor: (b) =>
        corridorClear(b, b.x + b.w, edited.x, Math.max(edited.y, b.y), Math.min(bottom, b.y + b.h)),
      corners: [
        [1, 0],
        [2, 3],
      ],
    },
    {
      n: [0, 1],
      gap: (b) => b.y - bottom,
      perp: (b) => overlap(edited.x, right, b.x, b.x + b.w),
      rectEdge: 0,
      corridor: (b) =>
        corridorClear(b, Math.max(edited.x, b.x), Math.min(right, b.x + b.w), bottom, b.y),
      corners: [
        [0, 3],
        [1, 2],
      ],
    },
    {
      n: [0, -1],
      gap: (b) => edited.y - (b.y + b.h),
      perp: (b) => overlap(edited.x, right, b.x, b.x + b.w),
      rectEdge: 2,
      corridor: (b) =>
        corridorClear(b, Math.max(edited.x, b.x), Math.min(right, b.x + b.w), b.y + b.h, edited.y),
      corners: [
        [3, 0],
        [2, 1],
      ],
    },
  ];

  const pageToLocal = (panel, pt) => [
    ((pt[0] / sxPage - panel.x) * 100) / panel.w,
    ((pt[1] / syPage - panel.y) * 100) / panel.h,
  ];
  const inBox = (v) => v[0] >= -0.01 && v[0] <= 100.01 && v[1] >= -0.01 && v[1] <= 100.01;

  // Couloir entre la case éditée et une voisine qui fait face (boîtes) : libre
  // d'occupation par une autre case sur l'envergure commune ? Sert à laisser
  // suivre une voisine éloignée (« même angle, écart conservé ») tout en
  // gardant les rangées intermédiaires opaques — sinon une case de 3e rangée
  // suivrait la déformation à travers celle du milieu.
  const corridorClear = (b, x0, x1, y0, y1) => {
    for (const p of panels) {
      if (p.id === editedPanelId || p.id === b.id) continue;
      if (Math.min(x1, p.x + p.w) - Math.max(x0, p.x) <= 0.5) continue;
      if (Math.min(y1, p.y + p.h) - Math.max(y0, p.y) <= 0.5) continue;
      return false;
    }
    return true;
  };

  for (const b of panels) {
    if (b.id === editedPanelId) continue;
    const isPoly = Boolean(b.clipPolygon);
    const sibVerts = isPoly ? parsePolygonVertices(b.clipPolygon) : null;
    const entry = getCurrent(b, isPoly ? sibVerts.length : 4, isPoly);
    const bRight = b.x + b.w;
    const bBottom = b.y + b.h;

    // Writes a vertex-level patch (excroissance following or restore): the
    // sibling's shape now carries the deformation, the followed edges are
    // flat, and corner radii stay per-vertex.
    const setVertexPatch = (newVerts, newCurves, newModes, newRadii, keepPoly = true) => {
      // N'écrit qu'un patch réel : si les valeurs formatées sont identiques à
      // l'état courant de la case, rien ne change (ré-application
      // idempotente, sans patch parasite).
      const nextPoly = keepPoly ? formatPolygonVertices(newVerts) : null;
      const nextCurves = newCurves.map((v) => round1(v));
      const sameCurves = JSON.stringify(entry.edgeCurves) === JSON.stringify(nextCurves);
      const sameModes = JSON.stringify(entry.edgeModes) === JSON.stringify(newModes);
      const sameRadii =
        entry.perVertexRadii === true
          ? formatVertexRadii(entry.cornerRadii) === formatVertexRadii(newRadii)
          : formatCornerRadii(entry.cornerRadii) === formatCornerRadii(newRadii);
      // L'entrée n'amorce clipPolygon qu'à la première écriture : avant,
      // la référence est le poly courant du panel.
      const samePoly = (entry.clipPolygon ?? b.clipPolygon ?? null) === nextPoly;
      if (samePoly && sameCurves && sameModes && sameRadii) return;
      entry.clipPolygon = nextPoly;
      entry.edgeCurves = nextCurves;
      entry.edgeModes = newModes;
      entry.cornerRadii = newRadii;
      entry.perVertexRadii = true;
      entry.changed = true;
    };

    for (const dir of DIRS) {
      const gap = dir.gap(b);
      // Negative gaps = the sibling already overlaps the edited panel; it is
      // kept in the band so shapes stay mirrored there too.
      if (gap < -detectMax) continue;
      if (!dir.perp(b)) continue;
      // Beyond the canonical band, a facing sibling still follows the
      // deformation (« même angle, écart conservé ») as long as no other panel
      // occupies the corridor between the two boxes over their common span.
      const inBand = gap <= detectMax;
      if (!inBand && !dir.corridor(b)) continue;

      const editedIdx = facingEdge(dir.n);
      if (mirrorEdges && editedIdx >= 0) {
        const srcCurve = curves[editedIdx];
        const srcMode = modes[editedIdx];
        const prevArr = parseEdgeCurves(prevCurves ?? edited.edgeCurves, verts.length);
        const src = pageEdge(edited, verts[editedIdx], verts[(editedIdx + 1) % verts.length]);
        const depth = srcCurve * src.bulgeScale; // signed apex depth, page units
        const srcP0 = src.p0;
        const srcP1 = src.p1;
        const sLen = Math.hypot(srcP1[0] - srcP0[0], srcP1[1] - srcP0[1]) || 1;
        const uh = [(srcP1[0] - srcP0[0]) / sLen, (srcP1[1] - srcP0[1]) / sLen];
        const rawU = (pt) => ((pt[0] - srcP0[0]) * uh[0] + (pt[1] - srcP0[1]) * uh[1]) / sLen;
        const heightAt = (u) =>
          srcMode === 'peak' ? depth * (1 - Math.abs(2 * u - 1)) : depth * 4 * u * (1 - u);

        // A box-derived polygon (one of our previous conversions) collapses
        // back to its box so re-following stays idempotent; hand-drawn
        // polygons are edited in place. The collapse is span-aware: knots
        // outside the source chord's span belong to another deformation
        // sharing this side and are kept — the re-follow then composes the
        // translated profile with the preserved knots instead of wiping them.
        const dirAxis = Math.abs(dir.n[1]) > 0.5 ? 'h' : 'v';
        const tangPage = dirAxis === 'h' ? 0 : 1;
        const srcPct0 = [
          edited.x + (verts[editedIdx][0] * edited.w) / 100,
          edited.y + (verts[editedIdx][1] * edited.h) / 100,
        ];
        const srcPct1 = [
          edited.x + (verts[(editedIdx + 1) % verts.length][0] * edited.w) / 100,
          edited.y + (verts[(editedIdx + 1) % verts.length][1] * edited.h) / 100,
        ];
        const spanLo = Math.min(srcPct0[tangPage], srcPct1[tangPage]);
        const spanHi = Math.max(srcPct0[tangPage], srcPct1[tangPage]);
        // Nœuds hors de l'envergure de cette source : conservés seulement si
        // une AUTRE case déformée les explique (une arête déformée d'elle qui
        // fait face ici et couvre leur position) — sinon ce sont les nœuds
        // périmés de cette source même (case déplacée) et l'effondrement
        // reste complet pour que la conversion reparte de son box.
        const explainers = [];
        for (const o of panels) {
          if (o.id === editedPanelId || o.id === b.id) continue;
          const oVerts = o.clipPolygon
            ? parsePolygonVertices(o.clipPolygon)
            : RECT_EDGE_VERTS.map((e) => [e[0][0], e[0][1]]);
          const oCurves = parseEdgeCurves(o.edgeCurves, oVerts.length);
          for (let i = 0; i < oVerts.length; i += 1) {
            if (Math.abs(oCurves[i]) <= 0.15) continue;
            const a = oVerts[i];
            const c2 = oVerts[(i + 1) % oVerts.length];
            const dx = c2[0] - a[0];
            const dy = c2[1] - a[1];
            const len = Math.hypot(dx, dy) || 1;
            const nx = dy / len;
            const ny = -dx / len;
            // L'arête déformée d'o pointe vers b (même direction que dir,
            // qui va de la case éditée vers b) : c'est elle qui a créé la
            // conversion dont le nœud porte la trace.
            if (nx * dir.n[0] + ny * dir.n[1] < 0.5) continue;
            const pa = [o.x + (a[0] * o.w) / 100, o.y + (a[1] * o.h) / 100];
            const pc = [o.x + (c2[0] * o.w) / 100, o.y + (c2[1] * o.h) / 100];
            const t0 = tangPage === 0 ? pa[0] : pa[1];
            const t1 = tangPage === 0 ? pc[0] : pc[1];
            explainers.push([Math.min(t0, t1), Math.max(t0, t1)]);
          }
        }
        const keepTest = (v) => {
          const c = dirAxis === 'h' ? b.x + (v[0] * b.w) / 100 : b.y + (v[1] * b.h) / 100;
          if (c >= spanLo - 1 && c <= spanHi + 1) return false; // à cette source : effondré
          return explainers.some(([lo, hi]) => c >= lo - 1 && c <= hi + 1);
        };
        const sibCount = isPoly ? sibVerts.length : 4;
        const sibCurvesRaw = parseEdgeCurves(b.edgeCurves, sibCount);
        const sibModesRaw = parseEdgeModes(b.edgeModes, sibCount);
        const collapsed = isPoly
          ? collapseBoxDerivedPoly(
              sibVerts,
              parseVertexRadii(b.cornerRadii, sibVerts.length),
              dirAxis,
              { keepTest, curves: sibCurvesRaw, modes: sibModesRaw }
            )
          : null;
        const frameVerts = collapsed
          ? collapsed.verts
          : isPoly
            ? sibVerts
            : RECT_EDGE_VERTS.map((e) => [e[0][0], e[0][1]]);
        const frameCurves = collapsed ? collapsed.curves : sibCurvesRaw;
        const frameModes = collapsed ? collapsed.modes : sibModesRaw;
        const frameRadii = collapsed
          ? collapsed.radii
          : isPoly
            ? parseVertexRadii(b.cornerRadii, sibCount)
            : parseCornerRadii(b.cornerRadii);

        // Sibling edges facing the deformed edge: the rect's cardinal edge,
        // or every frame edge (hand-drawn poly, fully or partially collapsed)
        // whose page normal opposes dir and whose span overlaps the source
        // chord.
        const candidates = [];
        if (!isPoly) {
          const [lp0, lp1] = RECT_EDGE_VERTS[dir.rectEdge];
          candidates.push({ idx: dir.rectEdge, e: pageEdge(b, lp0, lp1), local: [lp0, lp1] });
        } else {
          for (let ei = 0; ei < frameVerts.length; ei += 1) {
            const e = pageEdge(b, frameVerts[ei], frameVerts[(ei + 1) % frameVerts.length]);
            if (e.n[0] * -dir.n[0] + e.n[1] * -dir.n[1] < 0.5) continue;
            const u0 = rawU(e.p0);
            const u1 = rawU(e.p1);
            if (Math.min(Math.max(u0, u1), 1) - Math.max(Math.min(u0, u1), 0) < 0.02) continue;
            candidates.push({
              idx: ei,
              e,
              local: [frameVerts[ei], frameVerts[(ei + 1) % frameVerts.length]],
            });
          }
        }

        // Applies the source profile OFFSET ALONG ITS LOCAL NORMAL to one
        // facing sibling edge: the rendered gutter keeps the same perpendicular
        // thickness on flats, slopes and around rounded "bosses" / pointed
        // "arrows" (a plain translation would pinch the gutter on slopes).
        const followEdge = (cand) => {
          const e = cand.e;
          const u0r = rawU(e.p0);
          const u1r = rawU(e.p1);
          const lo = Math.min(u0r, u1r);
          const hi = Math.max(u0r, u1r);
          const uMin = Math.max(0, lo);
          const uMax = Math.min(1, hi);
          if (uMax - uMin < 0.02) return;
          // Slanted facing edges (not nearly parallel to the source chord)
          // have no exact vertex correspondence: scalar mirror only.
          const cross = Math.abs(src.n[0] * e.n[1] - src.n[1] * e.n[0]);
          if (cross > 0.2) {
            const uMid = clamp(rawU(e.mid), 0, 1);
            const scalar =
              ((src.n[0] * e.n[0] + src.n[1] * e.n[1]) * heightAt(uMid)) / e.bulgeScale;
            if (Math.abs(scalar) > 0.05) {
              setCurve(entry, cand.idx, clamp(scalar, -28, 28));
              setMode(entry, cand.idx, srcMode);
            }
            return;
          }
          // Perpendicular distance between the source chord line and the
          // sibling's facing line, along the sibling's outward normal. The
          // offset direction is the source's outward normal (towards the
          // sibling) so the GAP itself is preserved, not the axis distance.
          const g = (e.p0[0] - srcP0[0]) * e.n[0] + (e.p0[1] - srcP0[1]) * e.n[1];
          const gap = -g; // signed: > 0 = towards the sibling
          const gapAbs = Math.abs(gap);

          const baseAt = (u) => [
            srcP0[0] + uh[0] * u * sLen,
            srcP0[1] + uh[1] * u * sLen,
          ];
          const profileAt = (u) => {
            const b0 = baseAt(u);
            const h = heightAt(u);
            return [b0[0] + src.n[0] * h, b0[1] + src.n[1] * h];
          };
          const derivAt = (u) => {
            const dh =
              srcMode === 'peak' ? (u < 0.5 ? 2 * depth : -2 * depth) : 4 * depth * (1 - 2 * u);
            return [uh[0] * sLen + src.n[0] * dh, uh[1] * sLen + src.n[1] * dh];
          };
          const normalAt = (u) => {
            const d = derivAt(u);
            const l = Math.hypot(d[0], d[1]) || 1;
            return [d[1] / l, -d[0] / l];
          };
          const offsetAt = (u) => {
            const p0 = profileAt(u);
            const n0 = normalAt(u);
            return [p0[0] + n0[0] * gap, p0[1] + n0[1] * gap];
          };
          const lineIntersect = (p1, d1, p2, d2) => {
            const den = d1[0] * d2[1] - d1[1] * d2[0];
            if (Math.abs(den) < 1e-9) return null;
            const t = ((p2[0] - p1[0]) * d2[1] - (p2[1] - p1[1]) * d2[0]) / den;
            return [p1[0] + d1[0] * t, p1[1] + d1[1] * t];
          };
          // A pointed source has two straight halves: their offset lines meet
          // at a miter apex (constant perpendicular distance on both slopes).
          let peakApex = null;
          if (srcMode === 'peak') {
            const nL = normalAt(0.25);
            const nR = normalAt(0.75);
            const f0 = profileAt(0);
            const f1 = profileAt(1);
            const fMid = profileAt(0.5);
            peakApex = lineIntersect(
              [f0[0] + nL[0] * gap, f0[1] + nL[1] * gap],
              [fMid[0] - f0[0], fMid[1] - f0[1]],
              [f1[0] + nR[0] * gap, f1[1] + nR[1] * gap],
              [fMid[0] - f1[0], fMid[1] - f1[1]]
            );
          }
          const pointAt = (u) =>
            srcMode === 'peak' && Math.abs(u - 0.5) < 1e-4 && peakApex
              ? peakApex
              : offsetAt(u);
          const localAt = (u) => pageToLocal(b, pointAt(u));
          const inside = (L) => L[0] >= -0.02 && L[0] <= 100.02 && L[1] >= -0.02 && L[1] <= 100.02;

          // Snaps chain points that sit within a hair of the box border onto
          // it (offset endpoints can land just inside) and then drops knots
          // that collapse onto each other.
          const snapChain = (points) => {
            const out = [];
            for (const m of points) {
              const L = pageToLocal(b, m.pt);
              for (let c = 0; c < 2; c += 1) {
                if (Math.abs(L[c]) < 0.8) L[c] = 0;
                else if (Math.abs(L[c] - 100) < 0.8) L[c] = 100;
              }
              const P = isoPoint(b, L);
              const last = out[out.length - 1];
              if (last && Math.hypot(P[0] - last.pt[0], P[1] - last.pt[1]) < 0.08 * avgPageScale) continue;
              out.push({ ...m, pt: P });
            }
            return out;
          };

          // Replaces the candidate edge with the chain, keeping the other
          // frame vertices. Shared by the true offset and the legacy envelope.
          const commitChain = (chain, segCurves) => {
            if (chain.length < 2) return false;
            const chainLocal = chain.map((m) => pageToLocal(b, m.pt));
            for (const L of chainLocal) {
              for (let c = 0; c < 2; c += 1) {
                // Boundary crossings sit on the box edge up to float noise;
                // anything genuinely outside means the box cannot carry the
                // chain and the scalar mirror must be used instead.
                if (L[c] < 0) {
                  if (L[c] < -0.05) return false;
                  L[c] = 0;
                } else if (L[c] > 100) {
                  if (L[c] > 100.05) return false;
                  L[c] = 100;
                }
              }
            }
            if (!chainLocal.every(inBox)) return false;
            const baseCount = frameVerts.length;
            const extraKnots = chainLocal.length - 2;
            let newVerts;
            let newRadii;
            if (cand.idx === baseCount - 1) {
              // Wrap-around edge (cand.idx -> 0, e.g. left edge of a box):
              // chainLocal[0] replaces vertex cand.idx and chainLocal[last]
              // replaces vertex 0, so keeping indices aligned places vertex 0
              // first, then vertices 1..cand.idx-1, then chainLocal[0..last-1].
              newVerts = [
                chainLocal[chainLocal.length - 1],
                ...frameVerts.slice(1, cand.idx).map((v) => [v[0], v[1]]),
                ...chainLocal.slice(0, -1),
              ];
              newRadii = [...frameRadii, ...Array(Math.max(0, extraKnots)).fill(0)];
            } else {
              newVerts = [];
              for (let i = 0; i < baseCount; i += 1) {
                if (i === cand.idx) newVerts.push(...chainLocal);
                else if (i === (cand.idx + 1) % baseCount) continue;
                else newVerts.push([frameVerts[i][0], frameVerts[i][1]]);
              }
              newRadii = [...frameRadii];
              if (extraKnots > 0) {
                newRadii.splice(cand.idx + 1, 0, ...Array(extraKnots).fill(0));
              }
            }
            const newCurves = [...frameCurves];
            const newModes = [...frameModes];
            newCurves.splice(cand.idx, 1, ...segCurves);
            newModes.splice(cand.idx, 1, ...segCurves.map(() => 'curve'));
            setVertexPatch(newVerts, newCurves, newModes, newRadii, true);
            return true;
          };

          // Legacy translated-envelope path: used when the true offset cannot
          // be represented inside the sibling box (very distant facing panel,
          // deep point) — same angle, axis gap preserved.
          const legacyEnvelope = () => {
            const tvec = [e.n[0] * g, e.n[1] * g];
            const prof = (u) => {
              const p0 = profileAt(u);
              return [p0[0] + tvec[0], p0[1] + tvec[1]];
            };
            const dispAt = (X) => {
              const ur = rawU(X);
              if (ur < -0.001 || ur > 1.001) return [0, 0];
              const P = prof(clamp(ur, 0, 1));
              return [P[0] - X[0], P[1] - X[1]];
            };
            const d0 = dispAt(e.p0);
            const d1 = dispAt(e.p1);
            const apexInside = 0.5 > lo + 0.02 && 0.5 < hi - 0.02;
            const apexRel = (0.5 - lo) / (hi - lo || 1);
            const dispLen = (d) => Math.hypot(d[0], d[1]);
            const endpointsClear = dispLen(d0) < 0.05 * avgPageScale && dispLen(d1) < 0.05 * avgPageScale;
            const applyScalarToFrame = (scalar) => {
              const val = clamp(round1(scalar), -28, 28);
              if (collapsed) {
                const nextCurves = [...frameCurves];
                const nextModes = [...frameModes];
                nextCurves[cand.idx] = val;
                nextModes[cand.idx] = srcMode;
                setVertexPatch(frameVerts, nextCurves, nextModes, frameRadii, collapsed.partial);
              } else {
                setCurve(entry, cand.idx, val);
                setMode(entry, cand.idx, srcMode);
              }
            };
            const legacyScalar = () => {
              const dMid = dispAt(e.mid);
              const scalar = (dMid[0] * e.n[0] + dMid[1] * e.n[1]) / e.bulgeScale;
              if (Math.abs(scalar) < 0.05 && !endpointsClear && !collapsed) return;
              applyScalarToFrame(Math.abs(scalar) < 0.05 ? 0 : scalar);
            };
            const spansMatch = Math.abs(lo) < 0.02 && Math.abs(hi - 1) < 0.02;
            if (spansMatch && apexInside && (srcMode === 'curve' || Math.abs(apexRel - 0.5) < 0.06)) {
              legacyScalar();
              return;
            }
            const entries = [
              { u: u0r, pt: e.p0, on: u0r >= -0.001 && u0r <= 1.001 },
              { u: u1r, pt: e.p1, on: u1r >= -0.001 && u1r <= 1.001 },
            ];
            for (const k of [0, 0.5, 1]) {
              if (k > lo + 1e-4 && k < hi - 1e-4) entries.push({ u: k, pt: null, on: true });
            }
            entries.sort((a, b2) => a.u - b2.u);
            const chain = [];
            for (const en of entries) {
              const pt = en.pt === null ? prof(en.u) : en.on ? prof(clamp(en.u, 0, 1)) : en.pt;
              const last = chain[chain.length - 1];
              if (last && Math.hypot(pt[0] - last.pt[0], pt[1] - last.pt[1]) < 0.08 * avgPageScale) continue;
              chain.push({ u: en.u, on: en.on, pt });
            }
            if (u1r < u0r) chain.reverse();
            const snapped = snapChain(chain);
            if (snapped.length < 2) {
              legacyScalar();
              return;
            }
            const segCurves = [];
            for (let s = 0; s + 1 < snapped.length; s += 1) {
              const a = snapped[s];
              const c = snapped[s + 1];
              let val = 0;
              if (srcMode === 'curve' && a.on && c.on) {
                const segLen = Math.hypot(c.pt[0] - a.pt[0], c.pt[1] - a.pt[1]) || 1;
                const nSeg = [(c.pt[1] - a.pt[1]) / segLen, -(c.pt[0] - a.pt[0]) / segLen];
                const apex = prof((a.u + c.u) / 2);
                const chordMid = [(a.pt[0] + c.pt[0]) / 2, (a.pt[1] + c.pt[1]) / 2];
                val =
                  ((apex[0] - chordMid[0]) * nSeg[0] + (apex[1] - chordMid[1]) * nSeg[1]) /
                  e.bulgeScale;
                if (Math.abs(val) < 0.05) val = 0;
              }
              segCurves.push(clamp(round1(val), -28, 28));
            }
            if (!commitChain(snapped, segCurves)) legacyScalar();
          };

          // Scalar mirror fallback (same span / no room for a chain).
          const scalarMirror = () => {
            const ur = clamp(rawU(e.mid), uMin, uMax);
            const P = pointAt(ur);
            const D = [P[0] - e.mid[0], P[1] - e.mid[1]];
            const scalar = (D[0] * e.n[0] + D[1] * e.n[1]) / e.bulgeScale;
            if (Math.abs(scalar) < 0.05 && !collapsed) return;
            const val = Math.abs(scalar) < 0.05 ? 0 : clamp(round1(scalar), -28, 28);
            if (collapsed) {
              const nextCurves = [...frameCurves];
              const nextModes = [...frameModes];
              nextCurves[cand.idx] = val;
              nextModes[cand.idx] = srcMode;
              setVertexPatch(frameVerts, nextCurves, nextModes, frameRadii, collapsed.partial);
            } else {
              setCurve(entry, cand.idx, val);
              setMode(entry, cand.idx, srcMode);
            }
          };

          // Locate the part of the profile that stays inside the sibling box
          // (the box clips it near the source's corners). The run around the
          // source apex — or around the middle of the facing span when the
          // apex lies outside it — is the one the facing edge must follow.
          const findRun = (anchor) => {
            if (!inside(localAt(anchor))) return null;
            const N = 96;
            const samples = [];
            for (let i = 0; i <= N; i += 1) {
              const u = uMin + ((uMax - uMin) * i) / N;
              samples.push({ u, L: localAt(u) });
            }
            let ai = 0;
            let best = Infinity;
            for (let i = 0; i < samples.length; i += 1) {
              const d = Math.abs(samples[i].u - anchor);
              if (d < best && inside(samples[i].L)) {
                best = d;
                ai = i;
              }
            }
            if (!Number.isFinite(best)) return null;
            let si = ai;
            while (si > 0 && inside(samples[si - 1].L)) si -= 1;
            let ei = ai;
            while (ei < N && inside(samples[ei + 1].L)) ei += 1;
            const crossing = (uIn, uOut) => {
              let a = uIn;
              let z = uOut;
              for (let k = 0; k < 36; k += 1) {
                const m = (a + z) / 2;
                if (inside(localAt(m))) a = m;
                else z = m;
              }
              return a;
            };
            return {
              uStart: si === 0 ? uMin : crossing(samples[si].u, samples[si - 1].u),
              uEnd: ei === N ? uMax : crossing(samples[ei].u, samples[ei + 1].u),
            };
          };
          // The true offset is only used when the apex neighbourhood fits in
          // the sibling box; a deep point the box cannot carry falls back to
          // the legacy translated envelope. A sibling lying entirely under one
          // flank (apex outside its facing span) still follows the true offset
          // of that flank — the gutter stays perpendicular there too.
          const apexInSpan = 0.5 > uMin + 1e-4 && 0.5 < uMax - 1e-4;
          const apexOffsetInside = apexInSpan && inside(localAt(0.5));
          if (!inBand || (apexInSpan && !apexOffsetInside)) {
            legacyEnvelope();
            return;
          }
          const anchorU = apexInSpan ? 0.5 : (uMin + uMax) / 2;
          const runRange = findRun(anchorU);
          if (!runRange || runRange.uEnd - runRange.uStart < 0.02) {
            legacyEnvelope();
            return;
          }
          const { uStart, uEnd } = runRange;

          // Chain along the facing edge: the offset run (with the apex knot)
          // and, where the box leaves room, the untouched end(s) of the edge.
          const run = [{ u: uStart, pt: pointAt(uStart) }];
          if (uStart + 0.02 < 0.5 && 0.5 < uEnd - 0.02) run.push({ u: 0.5, pt: pointAt(0.5) });
          run.push({ u: uEnd, pt: pointAt(uEnd) });

          const srcFull = Array.from({ length: 129 }, (_, idx) => profileAt(idx / 128));
          const distToSource = (X) => {
            let d = Infinity;
            for (const P of srcFull) {
              d = Math.min(d, Math.hypot(P[0] - X[0], P[1] - X[1]));
            }
            return d;
          };
          // Keep an endpoint only where the box corner leaves room for it.
          const safeEnd = (X) => distToSource(X) > Math.max(0, gapAbs - 0.18 * avgPageScale);

          // The run meets the sibling edge either at the source clamp (a flat
          // extension back to the edge endpoint is needed) or on a box side.
          // A crossing of the side ADJACENT to the followed edge already
          // reaches the frame's next corner: adding that corner would make the
          // contour backtrack along the box border.
          const [lp0, lp1] = cand.local;
          const horizontal = Math.abs(lp0[1] - lp1[1]) < 1e-6;
          const onEdgeLine = (P) => {
            const L = pageToLocal(b, P);
            return horizontal ? Math.abs(L[1] - lp0[1]) < 1 : Math.abs(L[0] - lp0[0]) < 1;
          };
          const dist = (P, Q) => Math.hypot(P[0] - Q[0], P[1] - Q[1]);

          // The chain always runs from edge endpoint p0 to endpoint p1 (the
          // polygon's direction); the u parameters just say whether that is
          // increasing or decreasing along the source chord.
          const ascending = u1r >= u0r;
          const runOrdered = ascending ? run : [...run].reverse();
          const chain = [];
          const keepStart =
            safeEnd(e.p0) &&
            onEdgeLine(runOrdered[0].pt) &&
            dist(e.p0, runOrdered[0].pt) > 0.6 * avgPageScale;
          if (keepStart) chain.push({ u: u0r, pt: e.p0, flat: true });
          for (const m of runOrdered) {
            const last = chain[chain.length - 1];
            if (last && dist(m.pt, last.pt) < 0.08 * avgPageScale) continue;
            chain.push({ u: m.u, pt: m.pt, flat: false });
          }
          const lastRunPt = runOrdered[runOrdered.length - 1].pt;
          const keepEnd =
            safeEnd(e.p1) &&
            onEdgeLine(lastRunPt) &&
            dist(e.p1, lastRunPt) > 0.6 * avgPageScale;
          if (keepEnd) chain.push({ u: u1r, pt: e.p1, flat: true });
          const snappedChain = snapChain(chain);
          chain.length = 0;
          chain.push(...snappedChain);
          // Per-segment curve values: quadratic arcs matching the exact
          // perpendicular gap across the interior of the segment (avoiding
          // snapped-corner distortion that inflated one half asymmetrically).
          const segCurves = [];
          for (let s = 0; s + 1 < chain.length; s += 1) {
            const a = chain[s];
            const c = chain[s + 1];
            let val = 0;
            if (srcMode === 'curve' && !a.flat && !c.flat) {
              const segLen = Math.hypot(c.pt[0] - a.pt[0], c.pt[1] - a.pt[1]) || 1;
              const nSeg = [(c.pt[1] - a.pt[1]) / segLen, -(c.pt[0] - a.pt[0]) / segLen];
              const chordMid = [(a.pt[0] + c.pt[0]) / 2, (a.pt[1] + c.pt[1]) / 2];
              const proj = (P) =>
                ((P[0] - chordMid[0]) * nSeg[0] + (P[1] - chordMid[1]) * nSeg[1]) / e.bulgeScale;
              const midP = pointAt((a.u + c.u) / 2);
              const midVal = proj(midP);
              val = midVal;
              if (gapAbs > 0.05 * avgPageScale) {
                const target = gapAbs;
                let bestV = midVal;
                let bestErr = Infinity;
                for (let dv = -3; dv <= 3.001; dv += 0.05) {
                  const candV = midVal + dv;
                  const bulge = candV * e.bulgeScale;
                  const ctrl = [
                    chordMid[0] + nSeg[0] * bulge * 2,
                    chordMid[1] + nSeg[1] * bulge * 2,
                  ];
                  let err = 0;
                  for (let i = 4; i <= 12; i += 1) {
                    const t = i / 16;
                    const mt = 1 - t;
                    const qx = mt * mt * a.pt[0] + 2 * mt * t * ctrl[0] + t * t * c.pt[0];
                    const qy = mt * mt * a.pt[1] + 2 * mt * t * ctrl[1] + t * t * c.pt[1];
                    let md = Infinity;
                    for (const P of srcFull) {
                      const d = Math.hypot(qx - P[0], qy - P[1]);
                      if (d < md) md = d;
                    }
                    err += (md - target) ** 2;
                  }
                  if (err < bestErr) {
                    bestErr = err;
                    bestV = candV;
                  }
                }
                val = bestV;
              }
              if (Math.abs(val) < 0.05) val = 0;
            }
            segCurves.push(clamp(round1(val), -28, 28));
          }
          if (!commitChain(chain, segCurves)) scalarMirror();
        };

        // Flatten transition: previously-deformed edge now straight. Scalar
        // mirrors revert to 0; box-derived conversions collapse back — fully
        // to the plain rectangle when the side carried nothing else, or only
        // the in-span portion when other conversions share the side (their
        // knots outside the span are preserved).
        const restoreFollowed = () => {
          for (const cand of candidates) {
            if (collapsed) {
              setVertexPatch(
                collapsed.verts,
                collapsed.curves,
                collapsed.modes,
                collapsed.radii,
                collapsed.partial
              );
            } else {
              setCurve(entry, cand.idx, 0);
              setMode(entry, cand.idx, 'curve');
            }
          }
        };

        if (Math.abs(depth) > 0.05) {
          for (const cand of candidates) followEdge(cand);
        } else if (Math.abs(prevArr[editedIdx]) > 0.15) {
          restoreFollowed();
        }
      }
      // Corner mirroring stays between rectangles (polygons have no radii)
      // and within the canonical band: far panels follow the deformation only,
      // their glued corners make no sense at a distance.
      if (inBand && !isPoly && !editedIsPoly) {
        for (const [sibCorner, editedCorner] of dir.corners) {
          setCorner(entry, sibCorner, mirrorCorner(radii[editedCorner]));
        }
      }
    }
  }

  return Array.from(updates.values())
    .filter((entry) => entry.changed)
    .map((entry) => ({
      id: entry.id,
      patch: {
        edgeCurves: JSON.stringify(entry.edgeCurves),
        edgeModes: JSON.stringify(entry.edgeModes),
        cornerRadii: entry.perVertexRadii ? formatVertexRadii(entry.cornerRadii) : formatCornerRadii(entry.cornerRadii),
        ...(entry.clipPolygon !== undefined ? { clipPolygon: entry.clipPolygon } : {}),
      },
    }));
}

/**
 * Restores box-derived polygon conversions ("excroissance followings") that no
 * longer have any deformed panel facing their converted side — typically after
 * the deformed source panel was dragged elsewhere. A conversion keeps its
 * shape only while some panel with a matching deformed edge sits in the
 * canonical band on the other side of the converted side; otherwise the
 * polygon collapses back to its plain rectangle (rounded corners preserved).
 * Runs on move/resize commits, next to the canonical realignment.
 */
export function computeOrphanedConversionRestores(
  panels,
  { gapPct = FIXED_GAP_PCT, maxGap = 6.5, minDepth = 0.15 } = {}
) {
  const GAP = resolveFixedGapPct(gapPct);
  const detectMax = Math.max(maxGap, GAP + 1.5);
  const overlap1D = (a1, a2, b1, b2) => Math.min(a2, b2) - Math.max(a1, b1) > 1.5;

  // Même règle de visibilité que le suivi : au-delà de la bande canonique, une
  // source déformée fait toujours face si le couloir entre les deux boîtes est
  // libre sur leur envergure commune (aucune autre case entre les deux).
  const corridorClear = (excludeA, excludeB, x0, x1, y0, y1) => {
    for (const p of panels) {
      if (p.id === excludeA.id || p.id === excludeB.id) continue;
      if (Math.min(x1, p.x + p.w) - Math.max(x0, p.x) <= 0.5) continue;
      if (Math.min(y1, p.y + p.h) - Math.max(y0, p.y) <= 0.5) continue;
      return false;
    }
    return true;
  };

  // True when o carries a deformed edge (|curve| > minDepth) whose outward
  // normal faces nrm — the edge that would have created the conversion.
  const hasDeformedEdgeToward = (o, nrm) => {
    const oVerts = parsePolygonVertices(o.clipPolygon);
    const oCurves = parseEdgeCurves(o.edgeCurves, oVerts.length);
    for (let i = 0; i < oVerts.length; i += 1) {
      if (Math.abs(oCurves[i]) <= minDepth) continue;
      const a = oVerts[i];
      const c = oVerts[(i + 1) % oVerts.length];
      const dx = c[0] - a[0];
      const dy = c[1] - a[1];
      const len = Math.hypot(dx, dy) || 1;
      const nx = dy / len;
      const ny = -dx / len;
      if (nx * nrm[0] + ny * nrm[1] < 0.5) continue;
      return true;
    }
    return false;
  };

  // Per orientation and converted side (0 = top/left line, 1 = bottom/right):
  // the page-space normal the source's deformed edge must face, plus the band
  // and perpendicular-overlap tests between the source box and the sibling.
  const SPECS = {
    h: [
      {
        nrm: [0, 1],
        gap: (o, s) => s.y - (o.y + o.h),
        perp: (o, s) => overlap1D(o.x, o.x + o.w, s.x, s.x + s.w),
        corridor: (o, s) =>
          corridorClear(o, s, Math.max(o.x, s.x), Math.min(o.x + o.w, s.x + s.w), o.y + o.h, s.y),
      },
      {
        nrm: [0, -1],
        gap: (o, s) => o.y - (s.y + s.h),
        perp: (o, s) => overlap1D(o.x, o.x + o.w, s.x, s.x + s.w),
        corridor: (o, s) =>
          corridorClear(o, s, Math.max(o.x, s.x), Math.min(o.x + o.w, s.x + s.w), s.y + s.h, o.y),
      },
    ],
    v: [
      {
        nrm: [1, 0],
        gap: (o, s) => s.x - (o.x + o.w),
        perp: (o, s) => overlap1D(o.y, o.y + o.h, s.y, s.y + s.h),
        corridor: (o, s) =>
          corridorClear(o, s, o.x + o.w, s.x, Math.max(o.y, s.y), Math.min(o.y + o.h, s.y + s.h)),
      },
      {
        nrm: [-1, 0],
        gap: (o, s) => o.x - (s.x + s.w),
        perp: (o, s) => overlap1D(o.y, o.y + o.h, s.y, s.y + s.h),
        corridor: (o, s) =>
          corridorClear(o, s, s.x + s.w, o.x, Math.max(o.y, s.y), Math.min(o.y + o.h, s.y + s.h)),
      },
    ],
  };

  const updates = [];
  for (const s of panels) {
    if (!s.clipPolygon) continue;
    const sVerts = parsePolygonVertices(s.clipPolygon);
    if (sVerts.length <= 4) continue;
    const sRadii = parseVertexRadii(s.cornerRadii, sVerts.length);
    for (const dirAxis of ['h', 'v']) {
      const collapsed = collapseBoxDerivedPoly(sVerts, sRadii, dirAxis);
      if (!collapsed || collapsed.dropIndices.length === 0) continue;
      // Which box side was converted? The run's interior vertices drifted
      // inward from that side's line (top/left drift < 50, bottom/right > 50).
      const perp = dirAxis === 'h' ? 1 : 0;
      let side = null;
      let mixed = false;
      for (const i of collapsed.dropIndices) {
        const p = sVerts[i][perp];
        if (p <= 0.6 || p >= 99.4) continue; // on-line knot: no side information
        const here = p < 50 ? 0 : 1;
        if (side === null) side = here;
        else if (side !== here) mixed = true;
      }
      if (side === null || mixed) continue;
      const spec = SPECS[dirAxis][side];
      let faced = false;
      for (const o of panels) {
        if (o.id === s.id) continue;
        const gap = spec.gap(o, s);
        if (gap < -detectMax) continue;
        if (!spec.perp(o, s)) continue;
        if (gap > detectMax && !spec.corridor(o, s)) continue;
        if (hasDeformedEdgeToward(o, spec.nrm)) {
          faced = true;
          break;
        }
      }
      if (faced) continue;
      updates.push({
        id: s.id,
        patch: {
          clipPolygon: null,
          edgeCurves: JSON.stringify([0, 0, 0, 0]),
          edgeModes: JSON.stringify(['curve', 'curve', 'curve', 'curve']),
          cornerRadii: formatCornerRadii(collapsed.radii),
        },
      });
      break;
    }
  }
  return updates;
}

/**
 * Full canonical-gap realignment ("recalage") run after every deformation:
 * compares every pair of panels facing each other across a near-canonical gap
 * (overlaps and drifted gaps within the detection band included) and
 * re-establishes the exact canonical gap. For each pair the far-side panel
 * adapts: the right-hand panel of a horizontal pair moves its left (near) edge
 * to the greatest facing right edge + GAP, its right (far) edge staying fixed
 * ("s'adapte au plus grand") ; same rule vertically for the lower panel.
 * Anchored panels (the one just deformed) never move but still push their
 * neighbours. Iterated a few rounds so repairs propagate along the gutter
 * lines (an adapted panel becomes the facing neighbour of the next one).
 * Intentional wide gaps beyond detectMax are left untouched, so the pass only
 * snaps lines that were meant to share the canonical gutter.
 *
 * @param {Array<{id: string, x: number, y: number, w: number, h: number}>} panels
 * @param {string[]} anchoredIds ids frozen in place (the deformed panel(s))
 * @param {{gapPct?: number, minSize?: number, maxGap?: number}} opts
 * @returns {Array<{id: string, patch: {x?: number, y?: number, w?: number, h?: number}}>}
 */
export function computeCanonicalGapRealignment(
  panels,
  anchoredIds = [],
  { gapPct = FIXED_GAP_PCT, minSize = 8, maxGap = 6.5 } = {}
) {
  const GAP = resolveFixedGapPct(gapPct);
  const detectMax = Math.max(maxGap, GAP + 1.5);
  const anchored = new Set(anchoredIds);

  // Mutable working copies of every rect.
  const rects = new Map();
  for (const p of panels) rects.set(p.id, { x: p.x, y: p.y, w: p.w, h: p.h });
  const rectOf = (p) => rects.get(p.id);
  const overlap1D = (a1, a2, b1, b2) => Math.min(a2, b2) - Math.max(a1, b1) > 1.5;

  const MAX_ROUNDS = 6;
  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    let changed = false;

    // Horizontal gutter lines: every panel whose left edge sits within the
    // detection band of a facing right edge (canonical, drifted or overlapping)
    // is re-seated one canonical gap after the greatest of them.
    for (const b of panels) {
      if (anchored.has(b.id)) continue;
      const rb = rectOf(b);
      let maxExtent = -Infinity;
      for (const a of panels) {
        if (a.id === b.id) continue;
        const ra = rectOf(a);
        const gap = rb.x - (ra.x + ra.w);
        if (gap < -detectMax || gap > detectMax) continue;
        if (!overlap1D(ra.y, ra.y + ra.h, rb.y, rb.y + rb.h)) continue;
        maxExtent = Math.max(maxExtent, ra.x + ra.w);
      }
      if (!Number.isFinite(maxExtent)) continue;
      const targetX = clamp(round1(maxExtent + GAP), 0, rb.x + rb.w - minSize);
      if (Math.abs(targetX - rb.x) > 0.05) {
        rb.w = Math.max(minSize, round1(rb.x + rb.w - targetX));
        rb.x = targetX;
        changed = true;
      }
    }

    // Vertical gutter lines: same rule for the lower panel of every pair.
    for (const b of panels) {
      if (anchored.has(b.id)) continue;
      const rb = rectOf(b);
      let maxExtent = -Infinity;
      for (const a of panels) {
        if (a.id === b.id) continue;
        const ra = rectOf(a);
        const gap = rb.y - (ra.y + ra.h);
        if (gap < -detectMax || gap > detectMax) continue;
        if (!overlap1D(ra.x, ra.x + ra.w, rb.x, rb.x + rb.w)) continue;
        maxExtent = Math.max(maxExtent, ra.y + ra.h);
      }
      if (!Number.isFinite(maxExtent)) continue;
      const targetY = clamp(round1(maxExtent + GAP), 0, rb.y + rb.h - minSize);
      if (Math.abs(targetY - rb.y) > 0.05) {
        rb.h = Math.max(minSize, round1(rb.y + rb.h - targetY));
        rb.y = targetY;
        changed = true;
      }
    }

    if (!changed) break;
  }

  const updates = [];
  for (const p of panels) {
    if (anchored.has(p.id)) continue;
    const rb = rects.get(p.id);
    const patch = {};
    if (Math.abs(rb.x - p.x) > 0.05) patch.x = rb.x;
    if (Math.abs(rb.y - p.y) > 0.05) patch.y = rb.y;
    if (Math.abs(rb.w - p.w) > 0.05) patch.w = rb.w;
    if (Math.abs(rb.h - p.h) > 0.05) patch.h = rb.h;
    if (Object.keys(patch).length > 0) updates.push({ id: p.id, patch });
  }
  return updates;
}

/**
 * Magnetic alignment snap for a panel being moved or resized.
 * Aligns edges (`left`, `right`, `top`, `bottom`) with sibling panels' edges
 * (above/below/beside) and page bounds (0, 100) only when within `thresholdPct`.
 * Moving further past the threshold releases smoothly without forcing position.
 *
 * @param {Array<{id: string, x: number, y: number, w: number, h: number}>} panels
 * @param {string} targetPanelId
 * @param {{x: number, y: number, w: number, h: number}} rect
 * @param {{mode?: 'move'|'resize', dir?: string, thresholdPct?: number, minSize?: number, disabled?: boolean}} opts
 * @returns {{rect: {x: number, y: number, w: number, h: number}, guides: {x: number|null, y: number|null}}}
 */
export function computePanelSnap(
  panels,
  targetPanelId,
  rect,
  { mode = 'resize', dir = 'se', thresholdPct = 1.4, minSize = 8, disabled = false } = {}
) {
  const base = {
    x: round1(clamp(Number(rect?.x) || 0, 0, 100 - minSize)),
    y: round1(clamp(Number(rect?.y) || 0, 0, 100 - minSize)),
    w: round1(clamp(Number(rect?.w) || minSize, minSize, 100)),
    h: round1(clamp(Number(rect?.h) || minSize, minSize, 100)),
  };
  base.w = round1(clamp(base.w, minSize, 100 - base.x));
  base.h = round1(clamp(base.h, minSize, 100 - base.y));

  if (disabled || !Array.isArray(panels)) {
    return { rect: base, guides: { x: null, y: null } };
  }

  const xTargets = [0, 100];
  const yTargets = [0, 100];
  for (const p of panels) {
    if (!p || p.id === targetPanelId) continue;
    const px = Number(p.x);
    const py = Number(p.y);
    const pw = Number(p.w);
    const ph = Number(p.h);
    if (![px, py, pw, ph].every(Number.isFinite)) continue;
    xTargets.push(round1(px), round1(px + pw));
    yTargets.push(round1(py), round1(py + ph));
  }

  const findClosestTarget = (value, targets, maxDist) => {
    let bestTarget = null;
    let bestDist = maxDist + 1e-6;
    for (const t of targets) {
      const dist = Math.abs(t - value);
      if (dist <= bestDist) {
        bestDist = dist;
        bestTarget = t;
      }
    }
    return bestTarget;
  };

  let nx = base.x;
  let ny = base.y;
  let nw = base.w;
  let nh = base.h;
  let guideX = null;
  let guideY = null;

  if (mode === 'move') {
    const leftMatch = findClosestTarget(nx, xTargets, thresholdPct);
    const rightMatch = findClosestTarget(nx + nw, xTargets, thresholdPct);
    const leftDist = leftMatch !== null ? Math.abs(leftMatch - nx) : Infinity;
    const rightDist = rightMatch !== null ? Math.abs(rightMatch - (nx + nw)) : Infinity;
    if (leftDist <= rightDist && Number.isFinite(leftDist)) {
      const candX = round1(clamp(leftMatch, 0, 100 - nw));
      if (Math.abs(candX - leftMatch) <= 0.11) {
        nx = candX;
        guideX = leftMatch;
      }
    } else if (Number.isFinite(rightDist)) {
      const candX = round1(clamp(rightMatch - nw, 0, 100 - nw));
      if (Math.abs(candX + nw - rightMatch) <= 0.11) {
        nx = candX;
        guideX = rightMatch;
      }
    }

    const topMatch = findClosestTarget(ny, yTargets, thresholdPct);
    const bottomMatch = findClosestTarget(ny + nh, yTargets, thresholdPct);
    const topDist = topMatch !== null ? Math.abs(topMatch - ny) : Infinity;
    const bottomDist = bottomMatch !== null ? Math.abs(bottomMatch - (ny + nh)) : Infinity;
    if (topDist <= bottomDist && Number.isFinite(topDist)) {
      const candY = round1(clamp(topMatch, 0, 100 - nh));
      if (Math.abs(candY - topMatch) <= 0.11) {
        ny = candY;
        guideY = topMatch;
      }
    } else if (Number.isFinite(bottomDist)) {
      const candY = round1(clamp(bottomMatch - nh, 0, 100 - nh));
      if (Math.abs(candY + nh - bottomMatch) <= 0.11) {
        ny = candY;
        guideY = bottomMatch;
      }
    }
  } else {
    const rawDir = String(dir || '');
    if (rawDir.includes('e')) {
      const validXTargets = xTargets.filter((t) => t - nx >= minSize && t <= 100);
      const match = findClosestTarget(nx + nw, validXTargets, thresholdPct);
      if (match !== null) {
        nw = round1(match - nx);
        guideX = match;
      }
    } else if (rawDir.includes('w')) {
      const right = round1(nx + nw);
      const validXTargets = xTargets.filter((t) => t >= 0 && right - t >= minSize);
      const match = findClosestTarget(nx, validXTargets, thresholdPct);
      if (match !== null) {
        nx = round1(match);
        nw = round1(right - nx);
        guideX = match;
      }
    }

    if (rawDir.includes('s')) {
      const validYTargets = yTargets.filter((t) => t - ny >= minSize && t <= 100);
      const match = findClosestTarget(ny + nh, validYTargets, thresholdPct);
      if (match !== null) {
        nh = round1(match - ny);
        guideY = match;
      }
    } else if (rawDir.includes('n')) {
      const bottom = round1(ny + nh);
      const validYTargets = yTargets.filter((t) => t >= 0 && bottom - t >= minSize);
      const match = findClosestTarget(ny, validYTargets, thresholdPct);
      if (match !== null) {
        ny = round1(match);
        nh = round1(bottom - ny);
        guideY = match;
      }
    }
  }

  return {
    rect: { x: nx, y: ny, w: nw, h: nh },
    guides: { x: guideX, y: guideY },
  };
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function round1(v) {
  return Math.round(v * 10) / 10;
}
