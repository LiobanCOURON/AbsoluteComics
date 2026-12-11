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

export function hasNonDefaultShape(panel) {
  if (panel?.clipPolygon) return true;
  const curves = parseEdgeCurves(panel?.edgeCurves, 4);
  return curves.some((c) => Math.abs(c) > 0.2);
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

export function buildPanelSvgPathData(vertices, edgeCurves, width = 100, height = 100) {
  if (!vertices || vertices.length < 3) return '';
  const scaleX = width / 100;
  const scaleY = height / 100;
  const curves = parseEdgeCurves(edgeCurves, vertices.length);
  const parts = [];
  for (let i = 0; i < vertices.length; i += 1) {
    const p0 = vertices[i];
    const p1 = vertices[(i + 1) % vertices.length];
    const g = computeEdgeGeometry(p0, p1, curves[i], scaleX, scaleY);
    if (i === 0) {
      parts.push(`M ${g.x0.toFixed(2)} ${g.y0.toFixed(2)}`);
    }
    if (Math.abs(curves[i]) > 0.15) {
      parts.push(`Q ${g.cx.toFixed(2)} ${g.cy.toFixed(2)} ${g.x1.toFixed(2)} ${g.y1.toFixed(2)}`);
    } else {
      parts.push(`L ${g.x1.toFixed(2)} ${g.y1.toFixed(2)}`);
    }
  }
  parts.push('Z');
  return parts.join(' ');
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
 * Adapts adjacent ("collées") panels when one panel is resized, preserving inter-panel gap.
 * Rule ("s'adapte au plus grand"):
 * If two panels share an edge against one larger neighbor, shrinking one of the two
 * does NOT pull/affect the larger neighbor because the neighbor stays aligned to the
 * maximum extent of all panels sharing that boundary.
 */
export function computeAdjacentPanelsOnResize(
  panels,
  resizedPanelId,
  oldRect,
  newRect,
  { fixedGap = true, minSize = 8, maxGap = 6.5 } = {}
) {
  if (!fixedGap) return [];

  const updates = new Map();
  const getCurrent = (p) => updates.get(p.id) || { x: p.x, y: p.y, w: p.w, h: p.h };

  const overlap1D = (a1, a2, b1, b2) => Math.min(a2, b2) - Math.max(a1, b1) > 1.5;

  const oldRight = oldRect.x + oldRect.w;
  const newRight = newRect.x + newRect.w;
  const oldBottom = oldRect.y + oldRect.h;
  const newBottom = newRect.y + newRect.h;

  // 1. East edge moved (oldRight -> newRight)
  if (Math.abs(newRight - oldRight) > 0.05) {
    const rightNeighbors = panels.filter((b) => {
      if (b.id === resizedPanelId) return false;
      const gap = b.x - oldRight;
      return gap >= -0.5 && gap <= maxGap && overlap1D(oldRect.y, oldBottom, b.y, b.y + b.h);
    });

    for (const b of rightNeighbors) {
      const curB = getCurrent(b);
      const gap = b.x - oldRight;
      const leftSiblings = panels.filter((s) => {
        if (s.id === b.id) return false;
        const sRight = s.x + s.w;
        return (
          Math.abs(b.x - sRight - gap) <= 1.5 &&
          overlap1D(b.y, b.y + b.h, s.y, s.y + s.h)
        );
      });
      const maxExtent = leftSiblings.reduce((acc, s) => {
        const edge = s.id === resizedPanelId ? newRight : s.x + s.w;
        return Math.max(acc, edge);
      }, newRight);

      const targetX = clamp(round1(maxExtent + gap), 0, b.x + b.w - minSize);
      const targetW = round1(b.x + b.w - targetX);
      if (Math.abs(targetX - curB.x) > 0.05 || Math.abs(targetW - curB.w) > 0.05) {
        updates.set(b.id, { ...curB, x: targetX, w: Math.max(minSize, targetW) });
      }
    }
  }

  // 2. West edge moved (oldRect.x -> newRect.x)
  if (Math.abs(newRect.x - oldRect.x) > 0.05) {
    const leftNeighbors = panels.filter((b) => {
      if (b.id === resizedPanelId) return false;
      const bRight = b.x + b.w;
      const gap = oldRect.x - bRight;
      return gap >= -0.5 && gap <= maxGap && overlap1D(oldRect.y, oldBottom, b.y, b.y + b.h);
    });

    for (const b of leftNeighbors) {
      const curB = getCurrent(b);
      const bRight = b.x + b.w;
      const gap = oldRect.x - bRight;
      const rightSiblings = panels.filter((s) => {
        if (s.id === b.id) return false;
        return (
          Math.abs(s.x - bRight - gap) <= 1.5 &&
          overlap1D(b.y, b.y + b.h, s.y, s.y + s.h)
        );
      });
      const minExtent = rightSiblings.reduce((acc, s) => {
        const edge = s.id === resizedPanelId ? newRect.x : s.x;
        return Math.min(acc, edge);
      }, newRect.x);

      const targetRight = clamp(round1(minExtent - gap), b.x + minSize, 100);
      const targetW = round1(targetRight - b.x);
      if (Math.abs(targetW - curB.w) > 0.05) {
        updates.set(b.id, { ...curB, w: Math.max(minSize, targetW) });
      }
    }
  }

  // 3. South edge moved (oldBottom -> newBottom)
  if (Math.abs(newBottom - oldBottom) > 0.05) {
    const bottomNeighbors = panels.filter((b) => {
      if (b.id === resizedPanelId) return false;
      const gap = b.y - oldBottom;
      return gap >= -0.5 && gap <= maxGap && overlap1D(oldRect.x, oldRight, b.x, b.x + b.w);
    });

    for (const b of bottomNeighbors) {
      const curB = getCurrent(b);
      const gap = b.y - oldBottom;
      const topSiblings = panels.filter((s) => {
        if (s.id === b.id) return false;
        const sBottom = s.y + s.h;
        return (
          Math.abs(b.y - sBottom - gap) <= 1.5 &&
          overlap1D(b.x, b.x + b.w, s.x, s.x + s.w)
        );
      });
      const maxExtent = topSiblings.reduce((acc, s) => {
        const edge = s.id === resizedPanelId ? newBottom : s.y + s.h;
        return Math.max(acc, edge);
      }, newBottom);

      const targetY = clamp(round1(maxExtent + gap), 0, b.y + b.h - minSize);
      const targetH = round1(b.y + b.h - targetY);
      if (Math.abs(targetY - curB.y) > 0.05 || Math.abs(targetH - curB.h) > 0.05) {
        updates.set(b.id, { ...curB, y: targetY, h: Math.max(minSize, targetH) });
      }
    }
  }

  // 4. North edge moved (oldRect.y -> newRect.y)
  if (Math.abs(newRect.y - oldRect.y) > 0.05) {
    const topNeighbors = panels.filter((b) => {
      if (b.id === resizedPanelId) return false;
      const bBottom = b.y + b.h;
      const gap = oldRect.y - bBottom;
      return gap >= -0.5 && gap <= maxGap && overlap1D(oldRect.x, oldRight, b.x, b.x + b.w);
    });

    for (const b of topNeighbors) {
      const curB = getCurrent(b);
      const bBottom = b.y + b.h;
      const gap = oldRect.y - bBottom;
      const bottomSiblings = panels.filter((s) => {
        if (s.id === b.id) return false;
        return (
          Math.abs(s.y - bBottom - gap) <= 1.5 &&
          overlap1D(b.x, b.x + b.w, s.x, s.x + s.w)
        );
      });
      const minExtent = bottomSiblings.reduce((acc, s) => {
        const edge = s.id === resizedPanelId ? newRect.y : s.y;
        return Math.min(acc, edge);
      }, newRect.y);

      const targetBottom = clamp(round1(minExtent - gap), b.y + minSize, 100);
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
  { fixedGap = true } = {}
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
      }
    }

    if (changed) {
      updates.push({
        id: sib.id,
        patch: {
          clipPolygon: formatPolygonVertices(nextSibVerts),
          edgeCurves: JSON.stringify(sibCurves),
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

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function round1(v) {
  return Math.round(v * 10) / 10;
}
