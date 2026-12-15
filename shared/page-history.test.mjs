import test from 'node:test';
import assert from 'node:assert/strict';
import {
  arePageSnapshotsEqual,
  capturePageSnapshot,
  createPageHistoryManager,
} from './page-history.mjs';

function makeWorkspace({ x = 5, text = 'Salut' } = {}) {
  return {
    pages: [
      { id: 'pg_1', pageNumber: 1, title: 'Planche 1', notes: '', pageWidth: 1654, pageHeight: 2339, margin: 48, gutter: 24 },
    ],
    panels: [
      {
        id: 'pnl_1',
        pageId: 'pg_1',
        sortOrder: 1,
        x,
        y: 5,
        w: 40,
        h: 40,
        scriptText: 'Intro',
        imagePrompt: 'Harbor',
        mediaId: null,
        imageLayers: [],
      },
    ],
    bubbles: [
      {
        id: 'bbl_1',
        pageId: 'pg_1',
        panelId: 'pnl_1',
        type: 'speech',
        speaker: 'Hero',
        text,
        x: 10,
        y: 10,
        w: 20,
        h: 12,
        tailX: 18,
        tailY: 28,
        fontSize: 15,
        align: 'center',
        sortOrder: 1,
        positionLocked: false,
        tailStyle: 'straight',
      },
    ],
  };
}

test('capturePageSnapshot and arePageSnapshotsEqual isolate active page state', () => {
  const ws1 = makeWorkspace({ x: 5, text: 'A' });
  const ws2 = makeWorkspace({ x: 5, text: 'A' });
  const ws3 = makeWorkspace({ x: 15, text: 'A' });

  const s1 = capturePageSnapshot(ws1, 'pg_1');
  const s2 = capturePageSnapshot(ws2, 'pg_1');
  const s3 = capturePageSnapshot(ws3, 'pg_1');

  assert.equal(arePageSnapshotsEqual(s1, s2), true);
  assert.equal(arePageSnapshotsEqual(s1, s3), false);
});

test('createPageHistoryManager supports undo, redo, syncWithoutRecording, and clears redo on new edit', () => {
  const mgr = createPageHistoryManager({ maxEntries: 5 });

  mgr.initOrSync(makeWorkspace({ x: 5, text: 'V1' }), 'pg_1');
  assert.equal(mgr.canUndo('pg_1'), false);
  assert.equal(mgr.canRedo('pg_1'), false);

  // Repeating identical state does not create history entries
  mgr.initOrSync(makeWorkspace({ x: 5, text: 'V1' }), 'pg_1');
  assert.equal(mgr.canUndo('pg_1'), false);

  // V2 and V3 edits
  mgr.initOrSync(makeWorkspace({ x: 15, text: 'V2' }), 'pg_1');
  mgr.initOrSync(makeWorkspace({ x: 25, text: 'V3' }), 'pg_1');
  assert.equal(mgr.canUndo('pg_1'), true);

  // Undo -> V2
  const u1 = mgr.stepUndo('pg_1');
  assert.equal(u1.panels[0].x, 15);
  assert.equal(mgr.canRedo('pg_1'), true);

  // Undo -> V1
  const u2 = mgr.stepUndo('pg_1');
  assert.equal(u2.panels[0].x, 5);
  assert.equal(mgr.canUndo('pg_1'), false);

  // Redo -> V2
  const r1 = mgr.stepRedo('pg_1');
  assert.equal(r1.panels[0].x, 15);

  // Restoring synced snapshot doesn't push onto undo stack
  mgr.syncWithoutRecording(makeWorkspace({ x: 15, text: 'V2' }), 'pg_1');
  assert.equal(mgr.canRedo('pg_1'), true);

  // New edit V4 clears redo stack
  mgr.initOrSync(makeWorkspace({ x: 99, text: 'V4' }), 'pg_1');
  assert.equal(mgr.canRedo('pg_1'), false);
  assert.equal(mgr.canUndo('pg_1'), true);
});
