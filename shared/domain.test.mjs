import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FORMAT_PRESETS,
  buildGridPanels,
  sortPanelsByReadingOrder,
  getLayoutTemplates,
} from './formats.mjs';
import {
  slugifyProjectName,
  formatMediaFilename,
  buildRelativeMediaPath,
  parseExtensionFromMimeOrName,
} from './media-naming.mjs';
import {
  computePanelComfyDimensions,
  DEFAULT_COMFY_WORKFLOW,
  injectComfyWorkflow,
} from './comfy-math.mjs';
import { buildPdfFromJpegPages } from './pdf-builder.mjs';
import {
  parseChatSlashCommand,
  resolveDirectQwenWorkflowId,
} from './chat-commands.mjs';
import {
  MAX_PANEL_LAYERS,
  computeCornerScaleZoom,
  computeDragOffsetPct,
  computeImageBoxPct,
  computeImageBoxRect,
  formatPanelLayers,
  parsePanelLayers,
  resolveBoardDeleteAction,
  sanitizePanelLayers,
} from './panel-layers.mjs';
import {
  applyCornerShapeRect,
  buildPanelShapeSvgPathData,
  buildPanelSvgPathData,
  buildPolygonShapeSegments,
  buildRoundedRectPathData,
  computeAdjacentPanelsOnResize,
  computeCanonicalGapRealignment,
  computeNewPanelPlacement,
  computeObliqueSiblingAdaptation,
  computeOrphanedConversionRestores,
  computePanelShapeOverflow,
  computePanelSnap,
  computeRectShapeSiblingAdaptation,
  findPanelAtPoint,
  fixedGapPctForPage,
  getInclinationDeg,
  parseEdgeCurves,
  parsePolygonVertices,
  resolveCornerShapeRect,
  setEdgeInclinationDeg,
  snapAngleTo45,
  snapVertexAngleTo45,
} from './panel-geometry.mjs';

test('peak edge mode renders two straight segments to the displaced midpoint', () => {
  const rect = [
    [0, 0],
    [100, 0],
    [100, 100],
    [0, 100],
  ];
  const peak = buildPanelSvgPathData(rect, [20, 0, 0, 0], 100, 100, [
    'peak',
    'curve',
    'curve',
    'curve',
  ]);
  assert.ok(peak.includes('L 50.00 -20.00 L 100.00 0.00'), peak);
  assert.ok(!peak.includes('Q'), peak);

  const curved = buildPanelSvgPathData(rect, [20, 0, 0, 0], 100, 100, [
    'curve',
    'curve',
    'curve',
    'curve',
  ]);
  assert.ok(curved.includes('Q 50.00 -40.00 100.00 0.00'), curved);
});

test('computePanelShapeOverflow reports outward bulges only', () => {
  const outward = computePanelShapeOverflow({ edgeCurves: '[20,0,0,0]' });
  assert.equal(outward.top, 20);
  assert.equal(outward.minY, -20);
  assert.equal(outward.left, 0);
  assert.equal(outward.right, 0);
  assert.equal(outward.bottom, 0);

  const inward = computePanelShapeOverflow({ edgeCurves: '[-20,0,0,0]' });
  assert.equal(inward.top, 0);
  assert.equal(inward.bottom, 0);

  const plain = computePanelShapeOverflow({});
  assert.deepEqual(
    [plain.left, plain.top, plain.right, plain.bottom],
    [0, 0, 0, 0]
  );
});

test('computeRectShapeSiblingAdaptation mirrors the peak mode to the glued neighbour', () => {
  const panels = [
    { id: 'a', x: 0, y: 0, w: 48, h: 40 },
    { id: 'b', x: 0, y: 42, w: 48, h: 58 },
  ];
  const updates = computeRectShapeSiblingAdaptation(
    panels,
    'a',
    [0, 0, -12, 0],
    [0, 0, 0, 0],
    { fixedGap: true, edgeModes: ['curve', 'curve', 'peak', 'curve'] }
  );
  assert.equal(updates.length, 1);
  assert.equal(updates[0].id, 'b');
  assert.equal(updates[0].patch.edgeModes, '["peak","curve","curve","curve"]');
  // Miroir en coordonnées page : b est plus grande que a (bulgeScale 0,53
  // contre 0,44), donc une valeur plus faible suffit pour la même profondeur.
  assert.equal(updates[0].patch.edgeCurves, '[10,0,0,0]');
});

test('format presets include BD, Comics, Manga RTL, and Webtoon', () => {
  assert.equal(FORMAT_PRESETS.bd.readingDirection, 'ltr');
  assert.equal(FORMAT_PRESETS.manga.readingDirection, 'rtl');
  assert.equal(FORMAT_PRESETS.manga.grayscale, true);
  assert.equal(FORMAT_PRESETS.webtoon.readingDirection, 'ttb');
  assert.ok(getLayoutTemplates('webtoon')[0].id === 'webtoon_scroll');
});

test('sortPanelsByReadingOrder sorts LTR left-to-right and Manga RTL right-to-left', () => {
  const row = [
    { id: 'left', x: 0, y: 0, w: 48, h: 48 },
    { id: 'right', x: 52, y: 0, w: 48, h: 48 },
  ];
  const ltr = sortPanelsByReadingOrder(row, 'ltr');
  assert.deepEqual(
    ltr.map((p) => p.id),
    ['left', 'right']
  );

  const rtl = sortPanelsByReadingOrder(row, 'rtl');
  assert.deepEqual(
    rtl.map((p) => p.id),
    ['right', 'left']
  );
});

test('buildGridPanels produces bounded normalized coordinates and diagonal polygons', () => {
  const panels = buildGridPanels('grid_3x2', 'ltr', 2.4);
  assert.equal(panels.length, 6);
  for (const p of panels) {
    assert.ok(p.x >= 0 && p.x + p.w <= 100.1);
    assert.ok(p.y >= 0 && p.y + p.h <= 100.1);
  }

  const diagPanels = buildGridPanels('comic_diag', 'ltr', 2.4);
  assert.equal(diagPanels.length, 6);
  assert.ok(diagPanels[0].clipPolygon && diagPanels[0].clipPolygon.includes('0 0'));
  assert.ok(diagPanels[1].clipPolygon && diagPanels[1].clipPolygon.includes('100 100'));
});

test('media naming enforces ./images/<project>/xx-yyy.<ext>', () => {
  assert.equal(slugifyProjectName("Les Veilleurs d'Ardoise"), 'les-veilleurs-d-ardoise');
  assert.equal(formatMediaFilename(1, 2, 'png'), '01-002.png');
  assert.equal(
    buildRelativeMediaPath("Chroniques d'Été", 3, 14, 'webp'),
    './images/chroniques-d-ete/03-014.webp'
  );
  assert.equal(parseExtensionFromMimeOrName('image/jpeg', 'cover.jpeg'), 'jpg');
});

test('computePanelComfyDimensions returns multiples of 64 matching panel aspect ratio', () => {
  const page = { pageWidth: 1654, pageHeight: 2339, margin: 48 };
  const widePanel = { w: 100, h: 40 };
  const wideDim = computePanelComfyDimensions(widePanel, page, 1024);
  assert.equal(wideDim.width % 64, 0);
  assert.equal(wideDim.height % 64, 0);
  assert.equal(wideDim.orientation, 'landscape');
  assert.ok(wideDim.width > wideDim.height);

  const tallPanel = { w: 40, h: 90 };
  const tallDim = computePanelComfyDimensions(tallPanel, page, 1024);
  assert.equal(tallDim.orientation, 'portrait');
  assert.ok(tallDim.height > tallDim.width);
});

test('injectComfyWorkflow preserves integer types for dimensions and seed', () => {
  const workflow = injectComfyWorkflow(DEFAULT_COMFY_WORKFLOW, {
    prompt: 'Breton harbor mist',
    negative: 'blurry',
    width: 1152,
    height: 896,
    seed: 424242,
  });
  assert.equal(workflow['5'].inputs.width, 1152);
  assert.equal(workflow['5'].inputs.height, 896);
  assert.equal(workflow['3'].inputs.seed, 424242);
  assert.equal(workflow['6'].inputs.text, 'Breton harbor mist');
});

test('buildPdfFromJpegPages outputs valid PDF 1.4 structure', () => {
  const fakeJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);
  const pdfBytes = buildPdfFromJpegPages([
    { width: 800, height: 1131, jpegBytes: fakeJpeg },
    { width: 800, height: 1131, jpegBytes: fakeJpeg },
  ]);
  const text = new TextDecoder().decode(pdfBytes);
  assert.ok(text.startsWith('%PDF-1.4'));
  assert.ok(text.includes('/Count 2'));
  assert.ok(text.trimEnd().endsWith('%%EOF'));
});

test('computeAdjacentPanelsOnResize adapts adjacent panels and uses max extent for 2-vs-1 boundaries', () => {
  const panels = [
    { id: 'p1', x: 0, y: 0, w: 48.8, h: 46 },
    { id: 'p2', x: 51.2, y: 0, w: 48.8, h: 46 },
    { id: 'p3', x: 0, y: 48.4, w: 100, h: 51.6 },
  ];

  // Shrinking p1 height alone must NOT affect p3 because p2 still extends to y=46 ("s'adapte au plus grand")
  const shrinkOne = computeAdjacentPanelsOnResize(
    panels,
    'p1',
    { x: 0, y: 0, w: 48.8, h: 46 },
    { x: 0, y: 0, w: 48.8, h: 35 },
    { fixedGap: true }
  );
  assert.equal(shrinkOne.length, 0);

  // Expanding p1 downward past p2 MUST push p3 down while preserving the 2.4% gap
  const expandOne = computeAdjacentPanelsOnResize(
    panels,
    'p1',
    { x: 0, y: 0, w: 48.8, h: 46 },
    { x: 0, y: 0, w: 48.8, h: 55 },
    { fixedGap: true }
  );
  assert.equal(expandOne.length, 1);
  assert.equal(expandOne[0].id, 'p3');
  assert.equal(expandOne[0].patch.y, 57.4);

  // Moving p3's top edge upward MUST shrink both p1 and p2 equally
  const moveWideTop = computeAdjacentPanelsOnResize(
    panels,
    'p3',
    { x: 0, y: 48.4, w: 100, h: 51.6 },
    { x: 0, y: 40, w: 100, h: 60 },
    { fixedGap: true }
  );
  assert.equal(moveWideTop.length, 2);
  assert.equal(moveWideTop[0].patch.h, 37.6);
  assert.equal(moveWideTop[1].patch.h, 37.6);
});

test('computeAdjacentPanelsOnResize propagates along the whole gutter line (3x2 grid)', () => {
  const G = 2.4;
  const w = (100 - G) / 2;
  const h = (100 - 2 * G) / 3;
  const panels = [
    { id: 'p1', x: 0, y: 0, w, h },
    { id: 'p2', x: w + G, y: 0, w, h },
    { id: 'p4', x: 0, y: h + G, w, h },
    { id: 'p5', x: w + G, y: h + G, w, h },
    { id: 'p3', x: 0, y: 2 * (h + G), w, h },
    { id: 'p6', x: w + G, y: 2 * (h + G), w, h },
  ];

  // Expanding p1's east edge by +5 must shift the whole right column (p2, p5,
  // p6) to keep the canonical gap with the moved edge; each keeps its far
  // (right) edge on the page margin. The near-side column (p4, p3) must not move.
  const east = computeAdjacentPanelsOnResize(
    panels,
    'p1',
    { x: 0, y: 0, w, h },
    { x: 0, y: 0, w: w + 5, h },
    { fixedGap: true }
  );
  assert.deepEqual(
    east.map((u) => u.id).sort(),
    ['p2', 'p5', 'p6']
  );
  for (const u of east) {
    assert.equal(u.patch.x, Math.round((w + 5 + G) * 10) / 10);
    assert.equal(Math.round((u.patch.x + u.patch.w) * 10) / 10, 100);
  }

  // Same propagation along a horizontal gutter line: expanding p1's south edge
  // shifts the row directly below it (p4, p5), far edges (bottoms) preserved.
  // Row 3 (p3, p6) sits beyond the moved line and must not move.
  const south = computeAdjacentPanelsOnResize(
    panels,
    'p1',
    { x: 0, y: 0, w, h },
    { x: 0, y: 0, w, h: h + 5 },
    { fixedGap: true }
  );
  assert.deepEqual(
    south.map((u) => u.id).sort(),
    ['p4', 'p5']
  );
  for (const u of south) {
    assert.equal(u.patch.y, Math.round((h + 5 + G) * 10) / 10);
    const oldBottom = Math.round(((h + G) + h) * 10) / 10;
    assert.ok(Math.abs(u.patch.y + u.patch.h - oldBottom) <= 0.11);
  }
});

test('computeAdjacentPanelsOnResize pushes back panels already overlapping the moved edge', () => {
  // Real-page situation: the resized panel's bottom edge sits 5.4% INSIDE the
  // neighbour below (canonical gap 1.5). Expanding south must push that
  // neighbour — and the panel aligned with it — back out to the canonical gap.
  const panels = [
    { id: 'a', x: 58, y: 38, w: 42, h: 22 },
    { id: 'b', x: 51, y: 54.6, w: 49, h: 45.4 },
    { id: 'c', x: 0, y: 54.6, w: 49.3, h: 45.4 },
  ];
  const south = computeAdjacentPanelsOnResize(
    panels,
    'a',
    { x: 58, y: 38, w: 42, h: 22 },
    { x: 58, y: 38, w: 42, h: 24 },
    { fixedGap: true, gapPct: 1.5 }
  );
  assert.deepEqual(
    south.map((u) => u.id).sort(),
    ['b', 'c']
  );
  for (const u of south) {
    assert.equal(u.patch.y, 63.5);
  }

  // Same repair on a vertical edge: b starts 4% inside a's east edge.
  const pair = [
    { id: 'a', x: 0, y: 0, w: 50, h: 40 },
    { id: 'b', x: 46, y: 0, w: 30, h: 40 },
  ];
  const east = computeAdjacentPanelsOnResize(
    pair,
    'a',
    { x: 0, y: 0, w: 50, h: 40 },
    { x: 0, y: 0, w: 52, h: 40 },
    { fixedGap: true, gapPct: 1.5 }
  );
  assert.deepEqual(
    east.map((u) => u.id),
    ['b']
  );
  assert.equal(east[0].patch.x, 53.5);
});

test('computeObliqueSiblingAdaptation syncs oblique vertices and mirrored edge curves', () => {
  const panels = [
    { id: 'd1', x: 0, y: 0, w: 58, h: 36, clipPolygon: '0 0, 100 0, 0 92', edgeCurves: '[0,0,0]' },
    { id: 'd2', x: 0, y: 0, w: 58, h: 36, clipPolygon: '100 8, 100 100, 0 100', edgeCurves: '[0,0,0]' },
  ];
  const oldV = parsePolygonVertices(panels[0].clipPolygon);
  const newV = [
    [0, 0],
    [100, 0],
    [0, 76],
  ];
  const updates = computeObliqueSiblingAdaptation(panels, 'd1', oldV, newV, [0, -10, 0], {
    fixedGap: true,
  });
  assert.equal(updates.length, 1);
  assert.equal(updates[0].id, 'd2');
  assert.ok(updates[0].patch.clipPolygon.includes('0 84'));
  assert.equal(updates[0].patch.edgeCurves, '[0,0,10]');
});

test('buildPanelSvgPathData and findPanelAtPoint handle curved and triangular panels', () => {
  const path = buildPanelSvgPathData(
    [
      [0, 0],
      [100, 0],
      [0, 92],
    ],
    [0, 8, 0]
  );
  assert.ok(path.includes('Q '));

  const panels = [
    { id: 'd1', x: 0, y: 0, w: 58, h: 36, clipPolygon: '0 0, 100 0, 0 92' },
    { id: 'd2', x: 0, y: 0, w: 58, h: 36, clipPolygon: '100 8, 100 100, 0 100' },
  ];
  assert.equal(findPanelAtPoint(10, 8, panels)?.id, 'd1');
  assert.equal(findPanelAtPoint(48, 30, panels)?.id, 'd2');
});

test('buildRoundedRectPathData renders inward arcs for positive and negative radii', () => {
  const rounded = buildRoundedRectPathData([10, 10, 10, 10]);
  assert.ok(rounded.includes('C '));
  assert.ok(!rounded.includes('NaN'));

  const forward = buildRoundedRectPathData([-10, -10, -10, -10]);
  assert.equal(forward, rounded, 'negative radii only mark forward expansion, path uses |r|');

  const square = buildRoundedRectPathData([0, 0, 0, 0]);
  assert.ok(square.includes('L 0.00 0.00'));
  assert.ok(!square.includes('C '));
});

test('corner shape rects expand for forward rounding and round-trip back to the base rect', () => {
  const base = { x: 10, y: 20, w: 60, h: 40 };
  const forward = applyCornerShapeRect(base, [-6, 0, 0, 0]);
  assert.deepEqual(forward, { x: 4, y: 14, w: 66, h: 46 });
  assert.deepEqual(resolveCornerShapeRect(forward, [-6, 0, 0, 0]), base);

  const backward = applyCornerShapeRect(base, [6, 0, 0, 0]);
  assert.deepEqual(backward, base);
});

test('computeRectShapeSiblingAdaptation mirrors forward corners as inward cuts', () => {
  const panels = [
    { id: 'a', x: 0, y: 0, w: 48, h: 40, cornerRadii: '[0,-8,0,0]' },
    { id: 'b', x: 50.4, y: 0, w: 49.6, h: 40 },
  ];
  const updates = computeRectShapeSiblingAdaptation(panels, 'a', [0, 0, 0, 0], [0, -8, 0, 0], {
    fixedGap: true,
  });
  assert.equal(updates.length, 1);
  assert.equal(updates[0].id, 'b');
  assert.equal(updates[0].patch.cornerRadii, '[8,0,0,0]');
});

test('computeRectShapeSiblingAdaptation also mirrors inward corner cuts', () => {
  const panels = [
      { id: 'a', x: 0, y: 0, w: 48, h: 40, cornerRadii: '[0,0,0,12]' },
      { id: 'b', x: 0, y: 42, w: 48, h: 58, cornerRadii: '[8,0,0,0]' },
    ];
    const updates = computeRectShapeSiblingAdaptation(panels, 'a', [0, 0, 0, 0], [0, 0, 0, 12], {
      fixedGap: true,
    });
  assert.equal(updates.length, 1);
  assert.equal(updates[0].id, 'b');
  // The glued case below takes the same magnitude so both corners correspond
  assert.equal(updates[0].patch.cornerRadii, '[12,0,0,0]');
});

test('inclination helpers snap to 45 degrees and keep the cut inside the panel', () => {
  assert.equal(snapAngleTo45(43), 45);
  assert.equal(snapAngleTo45(40), 40);
  assert.equal(snapAngleTo45(87), 90);

  const verts = [
    [0, 0],
    [100, 0],
    [0, 92],
  ];
  const edgeIdx = 1;
  assert.ok(Math.abs(getInclinationDeg(verts, edgeIdx) - 45) < 12);
  const next = setEdgeInclinationDeg(verts.map((v) => [...v]), edgeIdx, 45);
  assert.ok(Math.abs(getInclinationDeg(next, edgeIdx) - 45) < 0.2);
  for (const [x, y] of next) {
    assert.ok(x >= 0 && x <= 100 && y >= 0 && y <= 100);
  }

  const dragged = snapVertexAngleTo45(
    [
      [0, 0],
      [41, 39],
      [0, 100],
    ],
    1,
    8
  );
  assert.deepEqual(dragged[1], [40, 40]);
});

test('fixed gap is a single canonical value for all panels and directions, not the current spacing', () => {
  const panels = [
    { id: 'c', x: 40, y: 40, w: 20, h: 20 },
    { id: 'e', x: 65, y: 40, w: 35, h: 20 },
    { id: 'w', x: 0, y: 40, w: 35, h: 20 },
    { id: 's', x: 40, y: 66, w: 20, h: 34 },
    { id: 'n', x: 40, y: 0, w: 20, h: 34 },
  ];
  // Every neighbour starts 5-6% away; enlarging c on all four sides must
  // re-place them at exactly the canonical gap (2.4), not their current gap.
  const updates = computeAdjacentPanelsOnResize(
    panels,
    'c',
    { x: 40, y: 40, w: 20, h: 20 },
    { x: 35, y: 35, w: 30, h: 30 },
    { fixedGap: true }
  );
  const byId = Object.fromEntries(updates.map((u) => [u.id, u.patch]));
  assert.equal(byId.e.x, 67.4); // new right edge (65) + 2.4
  assert.equal(byId.w.w, 32.6); // new left edge (35) - 2.4
  assert.equal(byId.s.y, 67.4); // new bottom edge (65) + 2.4
  assert.equal(byId.n.h, 32.6); // new top edge (35) - 2.4
});

test('fixed gap honours an explicit canonical gapPct in both axes', () => {
  const panels = [
    { id: 'a', x: 0, y: 0, w: 40, h: 40 },
    { id: 'e', x: 45, y: 0, w: 55, h: 40 },
    { id: 's', x: 0, y: 44, w: 40, h: 56 },
  ];
  const updates = computeAdjacentPanelsOnResize(
    panels,
    'a',
    { x: 0, y: 0, w: 40, h: 40 },
    { x: 0, y: 0, w: 50, h: 50 },
    { fixedGap: true, gapPct: 1.5 }
  );
  const byId = Object.fromEntries(updates.map((u) => [u.id, u.patch]));
  assert.equal(byId.e.x, 51.5);
  assert.equal(byId.s.y, 51.5);
});

test('fixedGapPctForPage derives the canonical gap from the page gutter', () => {
  assert.equal(fixedGapPctForPage(null), 2.4);
  assert.equal(fixedGapPctForPage({ gutter: 24, pageWidth: 1654 }), 1.5);
  assert.equal(fixedGapPctForPage({ gutter: 56, pageWidth: 800 }), 7);
  assert.equal(fixedGapPctForPage({ gutter: 0, pageWidth: 800 }), 2.4);
});

test('computeNewPanelPlacement finds a free slot one canonical gap from neighbours', () => {
  const panels = [{ id: 'a', x: 0, y: 0, w: 100, h: 40 }];
  const placed = computeNewPanelPlacement(panels, 2.4);
  assert.deepEqual(placed, { x: 0, y: 42.4, w: 40, h: 32 });
});

test('computeNewPanelPlacement returns null on a full page and full frame on an empty page', () => {
  assert.deepEqual(computeNewPanelPlacement([], 2.4), { x: 0, y: 0, w: 100, h: 100 });
  const full = [
    { id: '1', x: 0, y: 0, w: 48.8, h: 48.8 },
    { id: '2', x: 51.2, y: 0, w: 48.8, h: 48.8 },
    { id: '3', x: 0, y: 51.2, w: 48.8, h: 48.8 },
    { id: '4', x: 51.2, y: 51.2, w: 48.8, h: 48.8 },
  ];
  assert.equal(computeNewPanelPlacement(full, 2.4), null);

  // Freed bottom-right slot: placement must not overlap and must sit one gap away.
  const placed = computeNewPanelPlacement(full.slice(0, 3), 2.4);
  assert.ok(placed);
  const overlap = full
    .slice(0, 3)
    .some(
      (p) =>
        placed.x < p.x + p.w &&
        placed.x + placed.w > p.x &&
        placed.y < p.y + p.h &&
        placed.y + placed.h > p.y
    );
  assert.equal(overlap, false);
  const seps = full
    .slice(0, 3)
    .map((p) =>
      Math.max(
        p.x - (placed.x + placed.w),
        placed.x - (p.x + p.w),
        p.y - (placed.y + placed.h),
        placed.y - (p.y + p.h)
      )
    );
  assert.ok(
    Math.min(...seps) >= 2.4 - 0.01 && Math.min(...seps) <= 2.4 + 0.6,
    `separations=${seps}`
  );
});

test('computeCanonicalGapRealignment snaps a drifted gap back to the canonical gutter', () => {
  const panels = [
    { id: 'a', x: 0, y: 0, w: 46, h: 40 },
    { id: 'b', x: 51, y: 0, w: 24, h: 40 }, // écart dérivé : 5 au lieu de 2.4
    { id: 'c', x: 77.4, y: 0, w: 22.6, h: 40 }, // déjà canonique derrière b
  ];
  const updates = computeCanonicalGapRealignment(panels, [], { gapPct: 2.4 });
  const byId = Object.fromEntries(updates.map((u) => [u.id, u.patch]));
  assert.equal(byId.b.x, 48.4); // 46 + 2.4
  assert.equal(byId.b.w, 26.6); // bord droit 75 conservé
  assert.equal(byId.c, undefined); // c reste à l'écart canonique du nouveau bord de b
});

test('computeCanonicalGapRealignment pushes back a panel overlapping the deformed one', () => {
  // Page réelle : Case 7 (bas à 60) chevauche la Case 6 (haut à 54.6) de 5.4.
  const panels = [
    { id: 'seven', x: 53.5, y: 0, w: 46.5, h: 60 },
    { id: 'six', x: 53.5, y: 54.6, w: 46.5, h: 45.4 },
  ];
  const updates = computeCanonicalGapRealignment(panels, ['seven'], { gapPct: 1.5 });
  const byId = Object.fromEntries(updates.map((u) => [u.id, u.patch]));
  assert.equal(byId.six.y, 61.5); // bas de la Case 7 (60) + écart canonique 1.5
  assert.equal(byId.six.h, 38.5); // bord bas (100) conservé
  assert.equal(byId.seven, undefined); // la case déformée (ancrée) ne bouge plus
});

test('computeCanonicalGapRealignment leaves intentional wide gaps untouched', () => {
  const panels = [
    { id: 'a', x: 0, y: 0, w: 40, h: 50 },
    { id: 'b', x: 55, y: 0, w: 45, h: 50 }, // écart volontaire de 15 (> bande de détection)
  ];
  assert.deepEqual(computeCanonicalGapRealignment(panels, [], { gapPct: 1.5 }), []);
});

test('buildPanelShapeSvgPathData combines rounded corners and edge curves', () => {
  // Les arrondis ne masquent plus les bords courbes/pointus : une
  // excroissance de bord fonctionne sur une case arrondie.
  const rounded = buildPanelShapeSvgPathData(
    { cornerRadii: '[10,10,10,10]', edgeCurves: '[20,0,0,0]' },
    100,
    100
  );
  assert.ok(rounded.startsWith('M 10.00 0.00'), rounded);
  assert.ok(rounded.includes('Q 50.00 -40.00 90.00 0.00'), rounded);

  const peak = buildPanelShapeSvgPathData(
    {
      cornerRadii: '[10,10,10,10]',
      edgeCurves: '[20,0,0,0]',
      edgeModes: '["peak","curve","curve","curve"]',
    },
    100,
    100
  );
  assert.ok(peak.includes('L 50.00 -20.00 L 90.00 0.00'), peak);
  assert.ok(!peak.includes('Q'), peak);
});

test('computePanelShapeOverflow accounts for edge curves on rounded panels', () => {
  const ov = computePanelShapeOverflow({ cornerRadii: '[10,10,10,10]', edgeCurves: '[20,0,0,0]' });
  assert.equal(ov.top, 20);
  assert.equal(ov.left, 0);
  assert.equal(ov.right, 0);
  assert.equal(ov.bottom, 0);
});

test('computeRectShapeSiblingAdaptation deforms an oblique sibling like a diagonal', () => {
  // Case du haut (bord du bas courbe) au-dessus d'une case polygonale collée :
  // les arêtes qui font face reçoivent la déformation. Le bord oblique, non
  // parallèle à la corde source, suit en miroir scalaire.
  const panels = [
    { id: 'a', x: 0, y: 0, w: 48, h: 40 },
    { id: 'b', x: 0, y: 42, w: 48, h: 58, clipPolygon: '10 0, 100 0, 100 100, 0 100, 0 10' },
  ];
  const updates = computeRectShapeSiblingAdaptation(
    panels,
    'a',
    [0, 0, -12, 0],
    [0, 0, 0, 0],
    { fixedGap: true, edgeModes: ['curve', 'curve', 'peak', 'curve'] }
  );
  assert.equal(updates.length, 1);
  assert.equal(updates[0].id, 'b');
  const curves = JSON.parse(updates[0].patch.edgeCurves);
  const modes = JSON.parse(updates[0].patch.edgeModes);
  assert.equal(curves.length, 5);
  assert.equal(curves[0], 9); // bord du haut de b : miroir page-space de la pointe de a
  assert.equal(curves[4], 0.6); // la petite diagonale suit à peine
  assert.equal(modes[0], 'peak');
  assert.equal(modes[4], 'peak');
});

test('excroissance en pointe : les deux cases du dessous suivent la case déformée', () => {
  // Géométrie réelle de la planche : case 4 (rect) avec une pointe bas dont
  // l'apex tombe DANS l'envergure de la case 5 ; la case 6 est entièrement à
  // droite de l'apex. Les bords suivent le profil décalé le long de la normale
  // locale : plats hors de l'envergure de la corde source, puis pentes
  // parallèles aux diagonales de la pointe, à l'écart perpendiculaire exact.
  const panels = [
    { id: 'src', x: 15.6, y: 38.1, w: 51.5, h: 31.1 },
    { id: 'left', x: 0, y: 70.7, w: 49.3, h: 29.3, cornerRadii: '[0,0,12,0]' },
    { id: 'right', x: 50.8, y: 70.7, w: 49.2, h: 29.3 },
  ];
  const updates = computeRectShapeSiblingAdaptation(panels, 'src', [0, 0, 13.1, 0], [0, 0, 0, 0], {
    fixedGap: true,
    edgeModes: ['curve', 'curve', 'peak', 'curve'],
  });
  const left = updates.find((u) => u.id === 'left');
  const right = updates.find((u) => u.id === 'right');
  assert.ok(left && right);
  // Case 5 : hexagone — plat depuis le coin TL jusqu'à l'entrée de la corde
  // source (x page 15,6 → 31,6 local), pente parallèle jusqu'à l'apex, remontée
  // parallèle jusqu'au coin TR déplacé.
  assert.equal(left.patch.clipPolygon, '0 0, 31.3 0, 83.9 18.6, 100 12.9, 100 100, 0 100');
  assert.equal(JSON.parse(left.patch.edgeCurves).every((c) => c === 0), true);
  assert.equal(JSON.parse(left.patch.cornerRadii)[4], 12); // l'arrondi BR est conservé
  // Case 6 : pentagone — pente parallèle depuis son coin TL déplacé jusqu'à la
  // fin de la corde source (x page 67,3 → 33,5 local), puis plat jusqu'au coin TR.
  assert.equal(right.patch.clipPolygon, '0 11.6, 33.5 0, 100 0, 100 100, 0 100');
  // Gouttière perpendiculaire constante le long du flanc droit : le profil
  // suit la vraie normale locale (une translation verticale la pinçait).
  const fp = [50.8, 70.7 + (11.6 / 100) * 29.3];
  const fq = [50.8 + (33.5 / 100) * 49.2, 70.7];
  const srcCorner = [15.6 + 51.5, 38.1 + 31.1];
  const flankGap =
    Math.abs(
      (fq[0] - fp[0]) * (srcCorner[1] - fp[1]) - (fq[1] - fp[1]) * (srcCorner[0] - fp[0])
    ) / Math.hypot(fq[0] - fp[0], fq[1] - fp[1]);
  assert.ok(Math.abs(flankGap - 1.5) < 0.03, `gouttière perpendiculaire: ${flankGap}`);
  const gapAtApex =
    70.7 + (18.6 / 100) * 29.3 - (38.1 + 31.1 + 13.1 * ((51.5 + 31.1) / 200));
  assert.ok(Math.abs(gapAtApex - 1.5) < 0.15, `gouttière constante à l'apex: ${gapAtApex}`);
});

test('excroissance lointaine : la case au-dessous suit à travers un grand écart (couloir libre)', () => {
  // Géométrie réelle de la planche : la petite case 7 (pointe bas 12) surplombe
  // la case 6 d'environ 20 — hors bande canonique (6,5). Aucune case entre les
  // deux : la case 6 suit avec le même angle, son écart conservé — plat avant
  // la corde, pente exactement parallèle à la pointe, plat après.
  const panels = [
    { id: 'case4', x: 15.8, y: 47.3, w: 51.1, h: 31.1, edgeCurves: '[0,0,25,0]' },
    { id: 'src', x: 74.6, y: 37.5, w: 25.4, h: 22.3 },
    { id: 'far', x: 50.8, y: 79.9, w: 49.2, h: 20.1 },
  ];
  const updates = computeRectShapeSiblingAdaptation(panels, 'src', [0, 0, 12, 0], [0, 0, 0, 0], {
    fixedGap: true,
    gapPct: 1.5,
    edgeModes: ['curve', 'curve', 'peak', 'curve'],
  });
  const far = updates.find((u) => u.id === 'far');
  assert.ok(far, 'la case lointaine suit la déformation');
  assert.equal(far.patch.clipPolygon, '0 0, 48.4 0, 74.2 14.2, 100 0, 100 100, 0 100');
  assert.equal(JSON.parse(far.patch.edgeCurves).every((c) => c === 0), true);
  // Case 4, hors du couloir (à gauche de la corde) : aucune adaptation croisée.
  assert.equal(updates.find((u) => u.id === 'case4'), undefined);
});

test('excroissance lointaine occluse : la case intercalée bloque le suivi', () => {
  // Une case du milieu occupe le couloir : la case lointaine ne doit pas
  // suivre la déformation à travers elle (c'est la case du milieu qui commande
  // désormais l'espace) ; la case du milieu, elle, suit normalement.
  const panels = [
    { id: 'src', x: 0, y: 0, w: 50, h: 20 },
    { id: 'mid', x: 0, y: 22, w: 50, h: 10 },
    { id: 'far', x: 0, y: 60, w: 50, h: 30 },
  ];
  const updates = computeRectShapeSiblingAdaptation(panels, 'src', [0, 0, 12, 0], [0, 0, 0, 0], {
    fixedGap: true,
  });
  assert.equal(updates.find((u) => u.id === 'far'), undefined);
  assert.ok(updates.find((u) => u.id === 'mid'), 'la case intercalée, elle, suit');
});

test('deux excroissances sur un même côté : la conversion se compose au lieu d\'écraser', () => {
  // La case du bas porte déjà la conversion du V bas de la case 4 (v, sa
  // diagonale haut-gauche) ; la pointe bas de la case 7 (src), plus loin à
  // droite et à grande distance, doit s'y COMPOSER : la diagonale de v est
  // conservée, le V de src est traduit à son écart, et l'aplatissement de
  // src ne retire que sa propre contribution.
  const panels = [
    { id: 'src', x: 65, y: 37.5, w: 35, h: 22.3, edgeCurves: '[0,0,20,25]', edgeModes: '["curve","curve","peak","curve"]', cornerRadii: '[0,12,12,0]' },
    { id: 'v', x: 12.4, y: 46.3, w: 51.1, h: 31.1, edgeCurves: '[0,-0.2,-3.8,0,25,0]', edgeModes: '["curve","curve","curve","curve","peak","curve"]', cornerRadii: '[0,0,0,0,0,0]', clipPolygon: '0 0, 86.5 0, 86 7.6, 100 45.8, 100 100, 0 100' },
    { id: 'b', x: 50.8, y: 78.9, w: 49.2, h: 21.1, edgeCurves: '[0,0,0,0,0]', edgeModes: '["curve","curve","curve","curve","curve"]', cornerRadii: '[0,0,0,0,0]', clipPolygon: '0 24.2, 25.8 0, 100 0, 100 100, 0 100' },
  ];
  const opts = { fixedGap: true, edgeModes: ['curve', 'curve', 'peak', 'curve'], prevCurves: [0, 0, 20, 25] };
  const updates = computeRectShapeSiblingAdaptation(panels, 'src', [0, 0, 20, 25], [0, 12, 12, 0], opts);
  const b = updates.find((u) => u.id === 'b');
  assert.ok(b, 'la case au-dessous suit la pointe lointaine');
  assert.equal(b.patch.clipPolygon, '0 24.2, 25.8 0, 28.9 0, 64.4 27.2, 100 0, 100 100, 0 100');
  assert.equal(updates.find((u) => u.id === 'v'), undefined, 'la case source du V ne reçoit aucun patch parasite');
  // Ré-application à l'état obtenu : idempotence, aucun patch.
  const panels2 = panels.map((p) => (p.id === 'b' ? { ...p, ...b.patch } : p));
  const updates2 = computeRectShapeSiblingAdaptation(panels2, 'src', [0, 0, 20, 25], [0, 12, 12, 0], opts);
  assert.equal(updates2.length, 0, 'ré-application sans patch');
  // Aplatissement de la pointe : seule la contribution de src part, celle de v reste.
  const updates3 = computeRectShapeSiblingAdaptation(
    panels2.map((p) => (p.id === 'src' ? { ...p, edgeCurves: '[0,0,0,25]' } : p)),
    'src',
    [0, 0, 0, 25],
    [0, 12, 12, 0],
    { fixedGap: true, edgeModes: ['curve', 'curve', 'peak', 'curve'], prevCurves: [0, 0, 20, 25] }
  );
  const b3 = updates3.find((u) => u.id === 'b');
  assert.ok(b3, 'l\'aplatissement restitue le côté');
  assert.equal(b3.patch.clipPolygon, '0 24.2, 25.8 0, 100 0, 100 100, 0 100');
});

test('déplacement de la case déformée : les conversions suivent la nouvelle position', () => {
  // Les deux cases du dessous sont déjà converties (état stocké) ; la case 4
  // est déplacée de (+4,4 ; +1,9) — chevauchement léger de la corde. Chaque
  // conversion repart de son box (idempotent) et suit le profil traduit à la
  // nouvelle position relative.
  const panels = [
    { id: 'src', x: 20, y: 40, w: 51.5, h: 31.1 },
    {
      id: 'left',
      x: 0,
      y: 70.7,
      w: 49.3,
      h: 29.3,
      clipPolygon: '0 0, 31.6 0, 83.9 18.5, 100 12.8, 100 100, 0 100',
      edgeCurves: '[0,0,0,0,0,0]',
      edgeModes: '["curve","curve","curve","curve","curve","curve"]',
      cornerRadii: '[0,0,0,0,12,0]',
    },
    {
      id: 'right',
      x: 50.8,
      y: 70.7,
      w: 49.2,
      h: 29.3,
      clipPolygon: '0 11.7, 33.1 0, 100 0, 100 100, 0 100',
      edgeCurves: '[0,0,0,0,0]',
      edgeModes: '["curve","curve","curve","curve","curve"]',
      cornerRadii: '[0,0,0,0,0]',
    },
  ];
  const updates = computeRectShapeSiblingAdaptation(panels, 'src', [0, 0, 13.1, 0], [0, 0, 0, 0], {
    fixedGap: true,
    edgeModes: ['curve', 'curve', 'peak', 'curve'],
    prevCurves: [0, 0, 13.1, 0],
  });
  const left = updates.find((u) => u.id === 'left');
  const right = updates.find((u) => u.id === 'right');
  assert.ok(left && right, 'les deux cases suivent le déplacement');
  assert.equal(left.patch.clipPolygon, '0 0, 40.7 0, 92.8 18.4, 100 15.9, 100 100, 0 100');
  assert.equal(JSON.parse(left.patch.cornerRadii)[4], 12);
  assert.equal(right.patch.clipPolygon, '0 14.8, 41.9 0, 100 0, 100 100, 0 100');
});

test('computeOrphanedConversionRestores rend son rectangle à la conversion orpheline', () => {
  // La case convertie (suit une pointe bas) : sa source a été déplacée
  // ailleurs — plus aucune case déformée ne fait face à son côté haut.
  const converted = {
    id: 'left',
    x: 0,
    y: 70.7,
    w: 49.3,
    h: 29.3,
    clipPolygon: '0 0, 31.6 0, 83.9 18.5, 100 12.8, 100 100, 0 100',
    edgeCurves: '[0,0,0,0,0,0]',
    cornerRadii: '[0,0,0,0,12,0]',
  };
  const farSource = { id: 'src', x: 0, y: 10, w: 49.3, h: 20, edgeCurves: '[0,0,13.1,0]' };
  // Source lointaine mais couloir libre : la conversion reste légitime
  // (« même angle, écart conservé » vaut aussi à grande distance).
  const keptFar = computeOrphanedConversionRestores([converted, farSource], {});
  assert.equal(keptFar.length, 0);
  // Une case intercalée occulte la source lointaine : la conversion devient
  // orpheline (la case du milieu commande désormais ce bord) et redevient
  // un rectangle.
  const blocker = { id: 'blk', x: 0, y: 40, w: 49.3, h: 20 };
  const restores = computeOrphanedConversionRestores([converted, farSource, blocker], {});
  assert.equal(restores.length, 1);
  assert.equal(restores[0].id, 'left');
  assert.equal(restores[0].patch.clipPolygon, null);
  assert.equal(restores[0].patch.cornerRadii, '[0,0,12,0]'); // arrondi conservé
  // Une source déformée qui fait toujours face maintient la conversion.
  const nearSource = { id: 'src', x: 0, y: 40, w: 49.3, h: 28.7, edgeCurves: '[0,0,13.1,0]' };
  const kept = computeOrphanedConversionRestores([converted, nearSource], {});
  assert.equal(kept.length, 0);
});

test('excroissance courbe sur case plus large : bosse décalée puis plat', () => {
  // Source plus étroite que la voisine : la bosse parabolique ne couvre que
  // l'envergure de la corde source ; le reste du bord reste plat. Chaque
  // demi-arc est une Bézier quadratique ajustée pour garder l'écart
  // perpendiculaire (y compris aux épaules de la bosse).
  const panels = [
    { id: 'src', x: 0, y: 0, w: 40, h: 20 },
    { id: 'b', x: 0, y: 22, w: 60, h: 60 },
  ];
  const updates = computeRectShapeSiblingAdaptation(panels, 'src', [0, 0, 12, 0], [0, 0, 0, 0], {
    fixedGap: true,
  });
  const b = updates.find((u) => u.id === 'b');
  assert.ok(b);
  assert.equal(b.patch.clipPolygon, '0 0, 33.3 6, 67.3 0, 100 0, 100 100, 0 100');
  assert.deepEqual(JSON.parse(b.patch.edgeCurves), [-1.5, -1.5, 0, 0, 0, 0]);
  assert.equal(JSON.parse(b.patch.edgeModes).every((m) => m === 'curve'), true);
  // L'apex de la bosse est décalé de l'écart réel entre les deux cordes (2) :
  // la case n'est ni trop peu ni trop déformée.
  const srcApexY = 20 + 12 * ((40 + 20) / 200);
  const offsetApexY = 22 + (6 / 100) * 60;
  assert.ok(Math.abs(offsetApexY - srcApexY - 2) < 0.05, `bosse: ${offsetApexY - srcApexY}`);
});

test('aplatissement de la pointe : les cases converties redeviennent des rectangles', () => {
  const panels = [
    { id: 'src', x: 15.6, y: 38.1, w: 51.5, h: 31.1 },
    {
      id: 'left',
      x: 0,
      y: 70.7,
      w: 49.3,
      h: 29.3,
      clipPolygon: '0 0, 31.6 0, 83.9 18.5, 100 12.8, 100 100, 0 100',
      edgeCurves: '[0,0,0,0,0,0]',
      edgeModes: '["curve","curve","curve","curve","curve","curve"]',
      cornerRadii: '[0,0,0,0,12,0]',
    },
    {
      id: 'right',
      x: 50.8,
      y: 70.7,
      w: 49.2,
      h: 29.3,
      clipPolygon: '0 11.7, 33.1 0, 100 0, 100 100, 0 100',
      edgeCurves: '[0,0,0,0,0]',
      edgeModes: '["curve","curve","curve","curve","curve"]',
      cornerRadii: '[0,0,0,0,0]',
    },
  ];
  const updates = computeRectShapeSiblingAdaptation(
    panels,
    'src',
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    { fixedGap: true, edgeModes: ['curve', 'curve', 'peak', 'curve'], prevCurves: '[0,0,13.1,0]' }
  );
  const left = updates.find((u) => u.id === 'left');
  const right = updates.find((u) => u.id === 'right');
  assert.ok(left && right);
  assert.equal(left.patch.clipPolygon, null);
  assert.equal(JSON.parse(left.patch.cornerRadii).length, 4);
  assert.equal(JSON.parse(left.patch.cornerRadii)[2], 12); // l'arrondi BR est revenu à son indice
  assert.equal(right.patch.clipPolygon, null);
});

test('polygon panels render per-vertex rounded corners', () => {
  // Un polygone dérivé d'un rectangle garde ses coins arrondis (ici BL).
  const path = buildPanelSvgPathData(
    [
      [0, 0],
      [100, 0],
      [100, 100],
      [0, 100],
    ],
    [0, 0, 0, 0],
    200,
    100,
    null,
    [0, 0, 0, 10]
  );
  assert.ok(path.includes('C'), path); // bezier de coin présent
  const sharp = buildPanelSvgPathData(
    [
      [0, 0],
      [100, 0],
      [100, 100],
      [0, 100],
    ],
    [0, 0, 0, 0],
    200,
    100,
    null,
    [0, 0, 0, 0]
  );
  assert.ok(!sharp.includes('C'), sharp);
});

test('excroissance courbe vers la case du dessus : chaîne inversée et signes exacts', () => {
  // La voisine au-dessus est plus large que la source : son bord du bas est
  // parcouru droite→gauche (sens horaire) — la chaîne suit le profil traduit
  // avec les plats au-delà de la corde source et des demi-arcs rentrants
  // (négatifs) de sag depth × (b−a)² chacun.
  const panels = [
    { id: 'b', x: 0, y: 0, w: 60, h: 19.6 },
    { id: 'src', x: 0, y: 22, w: 40, h: 20 },
  ];
  const updates = computeRectShapeSiblingAdaptation(panels, 'src', [12, 0, 0, 0], [0, 0, 0, 0], {
    fixedGap: true,
  });
  const b = updates.find((u) => u.id === 'b');
  assert.ok(b);
  assert.equal(b.patch.clipPolygon, '0 0, 100 0, 100 100, 67.4 100, 33.3 81.6, 0 100');
  assert.deepEqual(JSON.parse(b.patch.edgeCurves), [0, 0, 0, -2.2, -2.3, 0]);
});

test('computeRectShapeSiblingAdaptation mirrors curves at equal pixel depth across sizes', () => {
  // a (40×20) au-dessus de b (40×60) : la même valeur brute donnerait des
  // courbes de profondeurs différentes (bulgeScale 0,30 contre 0,50) et un
  // intervalle variable. Le miroir page-space compense par le rapport.
  const panels = [
    { id: 'a', x: 0, y: 0, w: 40, h: 20 },
    { id: 'b', x: 0, y: 22, w: 40, h: 60 },
  ];
  const updates = computeRectShapeSiblingAdaptation(panels, 'a', [0, 0, -12, 0], [0, 0, 0, 0], {
    fixedGap: true,
  });
  const b = updates.find((u) => u.id === 'b');
  assert.ok(b);
  const curveB = JSON.parse(b.patch.edgeCurves)[0];
  assert.equal(curveB, 7.2); // 12 × 0,30 / 0,50
  // Les deux courbes rendues ont la même profondeur en pixels
  // (bulge = curve × (w+h)/200, avec w/h en px ×10 dans l'app).
  const depthA = 12 * ((400 + 200) / 200);
  const depthB = curveB * ((400 + 600) / 200);
  assert.ok(Math.abs(depthA - depthB) < 0.5, `${depthA} ~ ${depthB}`);
});

test('computeRectShapeSiblingAdaptation keeps sibling edge curves on corner-only gestures', () => {
  const panels = [
    { id: 'a', x: 0, y: 0, w: 48, h: 40 },
    {
      id: 'b',
      x: 50.4,
      y: 0,
      w: 49.6,
      h: 40,
      edgeCurves: '[0,0,0,8]',
      edgeModes: '["curve","curve","curve","peak"]',
    },
  ];
  const updates = computeRectShapeSiblingAdaptation(panels, 'a', [0, 0, 0, 0], [0, -8, 0, 0], {
    fixedGap: true,
    mirrorEdges: false,
  });
  const b = updates.find((u) => u.id === 'b');
  assert.ok(b);
  assert.equal(JSON.parse(b.patch.edgeCurves)[3], 8); // la courbe collée de b est préservée
  assert.equal(JSON.parse(b.patch.edgeModes)[3], 'peak');
  assert.equal(b.patch.cornerRadii, '[8,0,0,0]'); // le coin avant de a coupe toujours b
});

test('panel layers: sanitize drops invalid entries, clamps zoom/offset, dedupes ids, caps count', () => {
  const layers = sanitizePanelLayers([
    { mediaId: 'med_a', zoom: 0.05, offsetX: -999 }, // zoom clamped to min, offset to -260
    { mediaId: '', zoom: 2 }, // no media: dropped
    'not-an-object', // dropped
    { mediaId: 'med_b', fit: 'weird' }, // fit falls back to contain
    { id: 'lyr_dup', mediaId: 'med_c' },
    { id: 'lyr_dup', mediaId: 'med_d' }, // duplicate id: dropped
  ]);
  assert.equal(layers.length, 3);
  assert.equal(layers[0].zoom, 0.15);
  assert.equal(layers[0].offsetX, -260);
  assert.equal(layers[0].fit, 'contain');
  assert.ok(layers[0].id);
  assert.equal(layers[2].mediaId, 'med_c');
  assert.notEqual(layers[1].id, layers[2].id);

  const capped = sanitizePanelLayers(
    Array.from({ length: MAX_PANEL_LAYERS + 5 }, (_, i) => ({ mediaId: `med_${i}` }))
  );
  assert.equal(capped.length, MAX_PANEL_LAYERS);

  // Round-trip through the DB JSON format.
  const json = formatPanelLayers(layers);
  assert.deepEqual(parsePanelLayers(json).map((l) => l.mediaId), ['med_a', 'med_b', 'med_c']);
  assert.deepEqual(parsePanelLayers('not json'), []);
  assert.deepEqual(parsePanelLayers(null), []);
  assert.deepEqual(sanitizePanelLayers(undefined), []);
});

test('computeImageBoxRect & computeImageBoxPct handle contain/cover, zoom < 1 and > 1, and linear offsets', () => {
  // Square PNG (500x500) inside square box (400x400), scaled down to 0.5x and shifted right +25%, down -10%
  const shrunk = computeImageBoxRect(400, 400, 500, 500, {
    fit: 'contain',
    zoom: 0.5,
    offsetX: 25,
    offsetY: -10,
  });
  assert.equal(shrunk.w, 200);
  assert.equal(shrunk.h, 200);
  assert.equal(shrunk.centerX, 300); // 400 * (0.5 + 0.25)
  assert.equal(shrunk.centerY, 160); // 400 * (0.5 - 0.10)
  assert.equal(shrunk.x, 200);
  assert.equal(shrunk.y, 60);

  // Enlarged 2x cover on wide image (1000x500) inside tall box (200x400)
  const enlarged = computeImageBoxRect(200, 400, 1000, 500, {
    fit: 'cover',
    zoom: 2,
    offsetX: -20,
    offsetY: 15,
  });
  assert.equal(enlarged.baseH, 400);
  assert.equal(enlarged.baseW, 800);
  assert.equal(enlarged.w, 1600);
  assert.equal(enlarged.h, 800);
  assert.equal(enlarged.centerX, 60); // 200 * (0.5 - 0.20)

  // Shrunk cover (zoom 0.5) must keep natural aspect ratio without clipping to boxW
  const shrunkCover = computeImageBoxRect(200, 400, 1000, 500, {
    fit: 'cover',
    zoom: 0.5,
    offsetX: 0,
    offsetY: 0,
  });
  assert.equal(shrunkCover.w, 400);
  assert.equal(shrunkCover.h, 200);

  // Percentage helper matches pixel rect
  const pct = computeImageBoxPct(400, 400, 500, 500, {
    fit: 'contain',
    zoom: 0.5,
    offsetX: 25,
    offsetY: -10,
  });
  assert.equal(pct.widthPct, 50);
  assert.equal(pct.heightPct, 50);
  assert.equal(pct.leftPct, 50);
  assert.equal(pct.topPct, 15);
});

test('computeDragOffsetPct moves 1:1 with pointer delta and clamps to limits', () => {
  const moved = computeDragOffsetPct(10, -10, 40, 80, 200, 400);
  assert.equal(moved.offsetX, 30); // +40/200 * 100 = +20%
  assert.equal(moved.offsetY, 10); // +80/400 * 100 = +20%

  const clamped = computeDragOffsetPct(250, -250, 100, -100, 200, 200);
  assert.equal(clamped.offsetX, 260);
  assert.equal(clamped.offsetY, -260);
});

test('computeCornerScaleZoom enlarges outward, shrinks inward, and clamps to min/max', () => {
  // Center at (100, 100), start corner at (150, 150) (dist = 50*sqrt(2))
  const enlarged = computeCornerScaleZoom(1, 100, 100, 150, 150, 200, 200);
  assert.equal(enlarged, 2);

  const shrunk = computeCornerScaleZoom(1, 100, 100, 150, 150, 125, 125);
  assert.equal(shrunk, 0.5);

  const minClamped = computeCornerScaleZoom(1, 100, 100, 150, 150, 100, 100);
  assert.equal(minClamped, 0.15);

  const maxClamped = computeCornerScaleZoom(2, 100, 100, 150, 150, 500, 500);
  assert.equal(maxClamped, 4);
});

test('excroissance latérale (bord droit → gauche wrap-around) : polygone propre, aplatissement et orphelin', () => {
  const panels = [
    { id: 'left', x: 0, y: 0, w: 49, h: 36 },
    { id: 'right', x: 51, y: 0, w: 49, h: 36, edgeCurves: '[5,0,0,0]', cornerRadii: '[0,8,0,0]' },
  ];
  const updates = computeRectShapeSiblingAdaptation(panels, 'left', [0, 14, 0, 0], [0, 0, 0, 0], {
    fixedGap: true,
    edgeModes: ['curve', 'peak', 'curve', 'curve'],
    pageWidth: 1654,
    pageHeight: 2339,
  });
  const r = updates.find((u) => u.id === 'right');
  assert.ok(r, 'la case de droite suit le bord droit de la case de gauche');
  const verts = parsePolygonVertices(r.patch.clipPolygon);
  const curves = JSON.parse(r.patch.edgeCurves);
  const radii = JSON.parse(r.patch.cornerRadii);
  assert.equal(verts.length, 5, '5 sommets propres sans torsion ni duplication');
  assert.deepEqual(verts[1], [100, 0]);
  assert.deepEqual(verts[2], [100, 100]);
  assert.ok(verts[4][0] > 5 && verts[4][1] > 40 && verts[4][1] < 60, 'sommet de pointe au milieu du bord gauche');
  assert.equal(curves[0], 5, 'la courbe propre du bord haut est préservée à l’indice 0');
  assert.equal(radii[1], 8, 'l’arrondi TR est préservé à l’indice 1');

  const nextPanels = [
    { ...panels[0], edgeCurves: '[0,14,0,0]', edgeModes: '["curve","peak","curve","curve"]' },
    { ...panels[1], ...r.patch },
  ];
  const idemp = computeRectShapeSiblingAdaptation(nextPanels, 'left', [0, 14, 0, 0], [0, 0, 0, 0], {
    fixedGap: true,
    edgeModes: ['curve', 'peak', 'curve', 'curve'],
    prevCurves: [0, 14, 0, 0],
    pageWidth: 1654,
    pageHeight: 2339,
  });
  assert.equal(idemp.length, 0);

  const flat = computeRectShapeSiblingAdaptation(nextPanels, 'left', [0, 0, 0, 0], [0, 0, 0, 0], {
    fixedGap: true,
    prevCurves: [0, 14, 0, 0],
    pageWidth: 1654,
    pageHeight: 2339,
  });
  const rFlat = flat.find((u) => u.id === 'right');
  assert.ok(rFlat);
  assert.equal(rFlat.patch.clipPolygon, null);
  assert.equal(JSON.parse(rFlat.patch.edgeCurves)[0], 5);
  assert.equal(rFlat.patch.cornerRadii, '[0,8,0,0]');

  const orphans = computeOrphanedConversionRestores(
    [
      { ...panels[0], y: 60 },
      { ...panels[1], ...r.patch },
    ],
    {}
  );
  assert.equal(orphans.length, 1);
  assert.equal(orphans[0].patch.clipPolygon, null);
  assert.equal(orphans[0].patch.cornerRadii, '[0,8,0,0]');
});

test('page A4 non carrée : écart perpendiculaire en pixels constant sur excroissance bas et côté', () => {
  const pageW = 1654;
  const pageH = 2339;
  const samplePx = (panel) => {
    const verts = parsePolygonVertices(panel.clipPolygon);
    const curves = parseEdgeCurves(panel.edgeCurves, verts.length);
    const modes = panel.edgeModes ? JSON.parse(panel.edgeModes) : verts.map(() => 'curve');
    const pw = (panel.w / 100) * pageW;
    const ph = (panel.h / 100) * pageH;
    const ox = (panel.x / 100) * pageW;
    const oy = (panel.y / 100) * pageH;
    const segs = buildPolygonShapeSegments(verts, curves, modes, null, pw, ph);
    const pts = [];
    let cur = [0, 0];
    for (const s of segs) {
      if (s.type === 'M') {
        cur = [s.x, s.y];
      } else if (s.type === 'L') {
        for (let i = 0; i <= 160; i += 1) {
          const t = i / 160;
          pts.push([ox + cur[0] * (1 - t) + s.x * t, oy + cur[1] * (1 - t) + s.y * t]);
        }
        cur = [s.x, s.y];
      } else if (s.type === 'Q') {
        for (let i = 0; i <= 160; i += 1) {
          const t = i / 160;
          const mt = 1 - t;
          pts.push([
            ox + mt * mt * cur[0] + 2 * mt * t * s.cx + t * t * s.x,
            oy + mt * mt * cur[1] + 2 * mt * t * s.cy + t * t * s.y,
          ]);
        }
        cur = [s.x, s.y];
      }
    }
    return pts;
  };

  {
    const src = { id: 'p1', x: 0, y: 0, w: 49.25, h: 32, edgeCurves: '[0,0,14,0]' };
    const bot = { id: 'p3', x: 0, y: 33.5, w: 100, h: 30 };
    const upd = computeRectShapeSiblingAdaptation([src, bot], 'p1', [0, 0, 14, 0], [0, 0, 0, 0], {
      fixedGap: true,
      pageWidth: pageW,
      pageHeight: pageH,
    });
    const sib = { ...bot, ...upd[0].patch };
    const srcPts = samplePx(src).filter((p) => p[1] >= 0.32 * pageH - 0.5);
    const sibPts = samplePx(sib).filter((p) => p[1] <= 0.45 * pageH && p[0] >= 25 && p[0] <= 0.4925 * pageW - 10);
    const gaps = sibPts.map((q) => Math.min(...srcPts.map((p) => Math.hypot(p[0] - q[0], p[1] - q[1]))));
    const spread = Math.max(...gaps) - Math.min(...gaps);
    assert.ok(spread < 4, `écart bas A4 constant (${spread.toFixed(2)}px)`);
  }

  {
    const src = { id: 'p1', x: 0, y: 0, w: 49.25, h: 32, edgeCurves: '[0,14,0,0]' };
    const right = { id: 'p2', x: 50.75, y: 0, w: 49.25, h: 32 };
    const upd = computeRectShapeSiblingAdaptation([src, right], 'p1', [0, 14, 0, 0], [0, 0, 0, 0], {
      fixedGap: true,
      pageWidth: pageW,
      pageHeight: pageH,
    });
    const sib = { ...right, ...upd[0].patch };
    const srcPts = samplePx(src).filter((p) => p[0] >= 0.4925 * pageW - 0.5);
    const sibPts = samplePx(sib).filter((p) => p[0] <= 0.62 * pageW && p[1] >= 25 && p[1] <= 0.32 * pageH - 25);
    const gaps = sibPts.map((q) => Math.min(...srcPts.map((p) => Math.hypot(p[0] - q[0], p[1] - q[1]))));
    const spread = Math.max(...gaps) - Math.min(...gaps);
    assert.ok(spread < 3, `écart droite A4 constant (${spread.toFixed(2)}px)`);
  }
});

test('computePanelShapeOverflow tient compte du ratio largeur/hauteur', () => {
  const ovTall = computePanelShapeOverflow({ edgeCurves: '[0,20,0,0]', cornerRadii: '[0,0,0,0]' }, 200, 600);
  assert.ok(ovTall.right > 38 && ovTall.right < 42, `right overflow = ${ovTall.right}`);
  assert.equal(ovTall.left, 0);
});

test('computePanelSnap aligne largeur/hauteur avec les cases au-dessus/en-dessous sans forcer hors seuil', () => {
  const panels = [
    { id: 'top1', x: 0, y: 0, w: 58, h: 46 },
    { id: 'top2', x: 60.4, y: 0, w: 39.6, h: 42 },
    { id: 'bot1', x: 0, y: 48.4, w: 48.8, h: 51.6 },
    { id: 'bot2', x: 51.2, y: 48.4, w: 48.8, h: 51.6 },
  ];

  // Resize east edge of top1 near bot1's right edge (48.8) -> snaps cleanly + returns vertical guide
  const snapEast = computePanelSnap(
    panels,
    'top1',
    { x: 0, y: 0, w: 49.7, h: 46 },
    { mode: 'resize', dir: 'e', thresholdPct: 1.4 }
  );
  assert.deepEqual(snapEast.rect, { x: 0, y: 0, w: 48.8, h: 46 });
  assert.deepEqual(snapEast.guides, { x: 48.8, y: null });

  // Moving past the threshold does NOT force position
  const pastEast = computePanelSnap(
    panels,
    'top1',
    { x: 0, y: 0, w: 46.2, h: 46 },
    { mode: 'resize', dir: 'e', thresholdPct: 1.4 }
  );
  assert.deepEqual(pastEast.rect, { x: 0, y: 0, w: 46.2, h: 46 });
  assert.deepEqual(pastEast.guides, { x: null, y: null });

  // Resize south edge of top1 near top2's bottom edge (42) -> snaps height cleanly
  const snapSouth = computePanelSnap(
    panels,
    'top1',
    { x: 0, y: 0, w: 58, h: 42.9 },
    { mode: 'resize', dir: 's', thresholdPct: 1.4 }
  );
  assert.deepEqual(snapSouth.rect, { x: 0, y: 0, w: 58, h: 42 });
  assert.deepEqual(snapSouth.guides, { x: null, y: 42 });

  // Dragging in move mode snaps left/right/top/bottom edges within threshold
  const snapMove = computePanelSnap(
    panels,
    'top1',
    { x: 50.5, y: 1.0, w: 25, h: 25 },
    { mode: 'move', thresholdPct: 1.4 }
  );
  assert.deepEqual(snapMove.rect, { x: 51.2, y: 0, w: 25, h: 25 });
  assert.deepEqual(snapMove.guides, { x: 51.2, y: 0 });

  // Disabled (Alt held) preserves exact input rect without snapping
  const bypassed = computePanelSnap(
    panels,
    'top1',
    { x: 0, y: 0, w: 49.7, h: 46 },
    { mode: 'resize', dir: 'e', thresholdPct: 1.4, disabled: true }
  );
  assert.deepEqual(bypassed.rect, { x: 0, y: 0, w: 49.7, h: 46 });
  assert.deepEqual(bypassed.guides, { x: null, y: null });
});

test('resolveBoardDeleteAction preserves panel when background media is targeted', () => {
  const panelWithMedia = {
    id: 'pnl_1',
    mediaId: 'med_1',
    imageLayers: [{ id: 'lyr_1', mediaId: 'med_2' }],
  };
  const emptyPanel = { id: 'pnl_2', mediaId: null, imageLayers: [] };

  // Selected compositing layer -> only remove layer
  assert.equal(
    resolveBoardDeleteAction({
      panel: panelWithMedia,
      layerId: 'lyr_1',
      selectedArtworkTarget: null,
      boardMode: 'move',
    }),
    'remove-layer'
  );

  // Move mode on base background media -> clear base media, keep panel
  assert.equal(
    resolveBoardDeleteAction({
      panel: panelWithMedia,
      layerId: null,
      selectedArtworkTarget: null,
      boardMode: 'move',
    }),
    'clear-base-media'
  );

  // Resize mode with explicit Fond selection -> clear base media, keep panel
  assert.equal(
    resolveBoardDeleteAction({
      panel: panelWithMedia,
      layerId: null,
      selectedArtworkTarget: 'base',
      boardMode: 'resize',
    }),
    'clear-base-media'
  );

  // Move mode on empty panel -> noop (never delete panel accidentally)
  assert.equal(
    resolveBoardDeleteAction({
      panel: emptyPanel,
      layerId: null,
      selectedArtworkTarget: 'base',
      boardMode: 'move',
    }),
    'noop'
  );

  // Resize mode on panel box itself -> delete panel
  assert.equal(
    resolveBoardDeleteAction({
      panel: panelWithMedia,
      layerId: null,
      selectedArtworkTarget: null,
      boardMode: 'resize',
    }),
    'delete-panel'
  );

  // Selected bubble -> delete bubble
  assert.equal(
    resolveBoardDeleteAction({
      panel: null,
      bubbleId: 'bbl_1',
      layerId: null,
      selectedArtworkTarget: null,
      boardMode: 'resize',
    }),
    'delete-bubble'
  );
});

test('parseChatSlashCommand and resolveDirectQwenWorkflowId route /generate and /edit to Qwen 2.1', () => {
  assert.deepEqual(
    parseChatSlashCommand('  /generate Wide rainy harbor, ink and watercolor  '),
    { command: 'generate', prompt: 'Wide rainy harbor, ink and watercolor' }
  );
  assert.deepEqual(
    parseChatSlashCommand('/EDIT Make the sky golden sunset'),
    { command: 'edit', prompt: 'Make the sky golden sunset' }
  );
  assert.deepEqual(parseChatSlashCommand('/generate'), { command: 'generate', prompt: '' });
  assert.equal(parseChatSlashCommand('/generating something'), null);
  assert.equal(parseChatSlashCommand('Bonjour assistant'), null);

  const workflows = [
    { id: 'sdxl-base', name: 'SDXL Base', loadImageCount: 0 },
    { id: 'qwen-21-turbo-gen', name: 'Qwen 2.1 Turbo Gen', loadImageCount: 0 },
    { id: 'flux-edit', name: 'Flux I2I', loadImageCount: 1 },
    { id: 'qwen-21-edit', name: 'Qwen 2.1 Edit', loadImageCount: 1 },
  ];
  assert.equal(
    resolveDirectQwenWorkflowId(workflows, { defaultWorkflowId: 'sdxl-base' }, 'generate'),
    'qwen-21-turbo-gen'
  );
  assert.equal(
    resolveDirectQwenWorkflowId(workflows, { defaultI2iWorkflowId: 'flux-edit' }, 'edit'),
    'qwen-21-edit'
  );
});

