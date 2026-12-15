function clonePanel(panel) {
  return {
    id: panel.id,
    pageId: panel.pageId,
    sortOrder: Number(panel.sortOrder) || 1,
    x: Number(panel.x) || 0,
    y: Number(panel.y) || 0,
    w: Number(panel.w) || 0,
    h: Number(panel.h) || 0,
    clipPolygon: panel.clipPolygon || null,
    edgeCurves: panel.edgeCurves || null,
    edgeModes: panel.edgeModes || null,
    cornerRadii: panel.cornerRadii || null,
    borderWidth: Number(panel.borderWidth ?? 2.5),
    borderRadius: Number(panel.borderRadius ?? 2),
    scriptText: String(panel.scriptText || ''),
    imagePrompt: String(panel.imagePrompt || ''),
    negativePrompt: String(panel.negativePrompt || ''),
    mediaId: panel.mediaId || null,
    mediaAnchor: panel.mediaAnchor || 'free',
    imageFit: panel.imageFit || 'cover',
    imageZoom: Number(panel.imageZoom ?? 1),
    imageOffsetX: Number(panel.imageOffsetX ?? 0),
    imageOffsetY: Number(panel.imageOffsetY ?? 0),
    imageLayers: Array.isArray(panel.imageLayers)
      ? panel.imageLayers.map((l) => ({
          id: l.id,
          mediaId: l.mediaId,
          fit: l.fit || 'contain',
          zoom: Number(l.zoom ?? 1),
          offsetX: Number(l.offsetX ?? 0),
          offsetY: Number(l.offsetY ?? 0),
        }))
      : [],
    seed: panel.seed ?? null,
  };
}

function cloneBubble(bubble) {
  return {
    id: bubble.id,
    pageId: bubble.pageId,
    panelId: bubble.panelId || null,
    type: bubble.type || 'speech',
    speaker: String(bubble.speaker || ''),
    text: String(bubble.text || ''),
    x: Number(bubble.x) || 0,
    y: Number(bubble.y) || 0,
    w: Number(bubble.w) || 0,
    h: Number(bubble.h) || 0,
    tailX: Number(bubble.tailX) || 0,
    tailY: Number(bubble.tailY) || 0,
    fontSize: Number(bubble.fontSize ?? 15),
    align: bubble.align || 'center',
    sortOrder: Number(bubble.sortOrder) || 1,
    positionLocked: Boolean(bubble.positionLocked),
    tailStyle: bubble.tailStyle === 'curved' ? 'curved' : 'straight',
  };
}

export function capturePageSnapshot(workspace, pageId) {
  if (!workspace || !pageId) return null;
  const page = (workspace.pages || []).find((p) => p.id === pageId);
  if (!page) return null;

  const panels = (workspace.panels || [])
    .filter((p) => p.pageId === pageId)
    .slice()
    .sort((a, b) => a.sortOrder - b.sortOrder || String(a.id).localeCompare(String(b.id)))
    .map(clonePanel);

  const bubbles = (workspace.bubbles || [])
    .filter((b) => b.pageId === pageId)
    .slice()
    .sort((a, b) => a.sortOrder - b.sortOrder || String(a.id).localeCompare(String(b.id)))
    .map(cloneBubble);

  return {
    page: {
      id: page.id,
      title: String(page.title || ''),
      notes: String(page.notes || ''),
      pageWidth: Number(page.pageWidth) || 1654,
      pageHeight: Number(page.pageHeight) || 2339,
      margin: Number(page.margin ?? 48),
      gutter: Number(page.gutter ?? 24),
    },
    panels,
    bubbles,
  };
}

export function arePageSnapshotsEqual(a, b) {
  if (!a || !b) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Per-page undo/redo snapshot manager (supports Ctrl+Z / Ctrl+Y across all
 * panel, layer, shape, bubble, and page edits).
 */
export function createPageHistoryManager({ maxEntries = 40 } = {}) {
  const byPage = new Map();

  function getBucket(pageId) {
    if (!byPage.has(pageId)) {
      byPage.set(pageId, { current: null, undo: [], redo: [] });
    }
    return byPage.get(pageId);
  }

  return {
    initOrSync(workspace, pageId) {
      const snap = capturePageSnapshot(workspace, pageId);
      if (!snap) return;
      const bucket = getBucket(pageId);
      if (!bucket.current) {
        bucket.current = snap;
        return;
      }
      if (!arePageSnapshotsEqual(bucket.current, snap)) {
        bucket.undo.push(bucket.current);
        if (bucket.undo.length > maxEntries) {
          bucket.undo.shift();
        }
        bucket.redo = [];
        bucket.current = snap;
      }
    },

    syncWithoutRecording(workspace, pageId) {
      const snap = capturePageSnapshot(workspace, pageId);
      if (!snap) return;
      const bucket = getBucket(pageId);
      bucket.current = snap;
    },

    canUndo(pageId) {
      if (!pageId || !byPage.has(pageId)) return false;
      return byPage.get(pageId).undo.length > 0;
    },

    canRedo(pageId) {
      if (!pageId || !byPage.has(pageId)) return false;
      return byPage.get(pageId).redo.length > 0;
    },

    stepUndo(pageId) {
      if (!pageId || !byPage.has(pageId)) return null;
      const bucket = byPage.get(pageId);
      if (bucket.undo.length === 0) return null;
      const prev = bucket.undo.pop();
      if (bucket.current) {
        bucket.redo.push(bucket.current);
      }
      bucket.current = prev;
      return prev;
    },

    stepRedo(pageId) {
      if (!pageId || !byPage.has(pageId)) return null;
      const bucket = byPage.get(pageId);
      if (bucket.redo.length === 0) return null;
      const next = bucket.redo.pop();
      if (bucket.current) {
        bucket.undo.push(bucket.current);
        if (bucket.undo.length > maxEntries) {
          bucket.undo.shift();
        }
      }
      bucket.current = next;
      return next;
    },

    clear() {
      byPage.clear();
    },
  };
}
