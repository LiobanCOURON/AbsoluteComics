import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createStorage } from './db.mjs';

test('SQLite storage initializes seed projects, creates new projects, and saves ./images/<project>/xx-yyy.<ext>', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'abs-comics-'));
  const dataDir = path.join(tmpRoot, 'data');
  const imagesDir = path.join(tmpRoot, 'images');
  const seedDir = path.join(process.cwd(), 'seed-assets');

  const storage = createStorage({ rootDir: tmpRoot, dataDir, imagesDir, seedDir });

  try {
    const initial = storage.listProjects();
    assert.ok(initial.length >= 2);

    const created = storage.createProject({
      title: "Test Chronique d'Été",
      format: 'manga',
      synopsis: 'Un test de manga RTL.',
    });
    assert.equal(created.project.slug, 'test-chronique-d-ete');
    assert.equal(created.project.readingDirection, 'rtl');
    assert.equal(created.pages.length, 1);
    assert.ok(created.panels.length >= 4);

    // Save a PNG buffer on page 1
    const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const asset1 = storage.saveMediaAsset({
      projectId: created.project.id,
      pageNumber: 1,
      category: 'panel',
      title: 'Case 1',
      prompt: 'test prompt',
      width: 896,
      height: 1152,
      buffer: fakePng,
      mimeType: 'image/png',
      fileName: 'gen.png',
    });

    assert.equal(asset1.relativePath, './images/test-chronique-d-ete/01-001.png');
    const diskPath = path.join(imagesDir, 'test-chronique-d-ete', '01-001.png');
    assert.ok(fs.existsSync(diskPath));

    const asset2 = storage.saveMediaAsset({
      projectId: created.project.id,
      pageNumber: 1,
      category: 'panel',
      title: 'Case 2',
      buffer: fakePng,
      mimeType: 'image/png',
    });
    assert.equal(asset2.relativePath, './images/test-chronique-d-ete/01-002.png');

    // Assign asset to first panel and verify persistence
    const updatedPanel = storage.updatePanel(created.panels[0].id, {
      mediaId: asset1.id,
      scriptText: 'Action test',
    });
    assert.equal(updatedPanel.mediaId, asset1.id);
    assert.equal(updatedPanel.mediaPath, './images/test-chronique-d-ete/01-001.png');

    // Split panel diagonally and verify polygon geometry persists
    const splitChild = storage.splitPanel(created.panels[0].id, 'diagonal');
    assert.ok(splitChild.clipPolygon.includes('100 100'));
    const wsAfterSplit = storage.getProjectWorkspace(created.project.id);
    const parentAfter = wsAfterSplit.panels.find((p) => p.id === created.panels[0].id);
    assert.ok(parentAfter.clipPolygon.includes('0 0'));

    // Lock media anchor to center and verify offset resets to 0
    const centeredPanel = storage.updatePanel(splitChild.id, {
      mediaId: asset2.id,
      imageOffsetX: 35,
      imageOffsetY: -20,
      mediaAnchor: 'center',
    });
    assert.equal(centeredPanel.mediaAnchor, 'center');
    assert.equal(centeredPanel.imageOffsetX, 0);
    assert.equal(centeredPanel.imageOffsetY, 0);

    // Batch update panels atomically (fixed-gap & oblique curve adaptation)
    const batched = storage.batchUpdatePanels([
      {
        id: parentAfter.id,
        patch: { clipPolygon: '0 0, 100 0, 0 85', edgeCurves: JSON.stringify([0, 6.5, 0]) },
      },
      {
        id: splitChild.id,
        patch: { clipPolygon: '100 15, 100 100, 0 100', edgeCurves: JSON.stringify([0, 0, -6.5]) },
      },
    ]);
    assert.equal(batched.length, 2);
    assert.equal(batched[0].edgeCurves, JSON.stringify([0, 6.5, 0]));
    assert.equal(batched[1].edgeCurves, JSON.stringify([0, 0, -6.5]));

    // Bubbles: positionLocked and curved tailStyle
    const bubble = storage.createBubble(created.pages[0].id, {
      panelId: splitChild.id,
      text: 'Réplique test',
      positionLocked: true,
      tailStyle: 'curved',
    });
    assert.equal(bubble.panelId, splitChild.id);
    assert.equal(bubble.positionLocked, true);
    assert.equal(bubble.tailStyle, 'curved');

    // Persist and clear Co-Creation AI chat messages with contextMediaId
    const msg = storage.addChatMessage(created.project.id, {
      role: 'user',
      text: 'Génère une scène de duel sous la pluie.',
      panelId: splitChild.id,
      contextMediaId: asset1.id,
    });
    assert.equal(msg.role, 'user');
    assert.equal(msg.contextMediaId, asset1.id);
    assert.equal(storage.getProjectWorkspace(created.project.id).chatMessages.length, 1);
    storage.clearChatMessages(created.project.id);
    assert.equal(storage.getProjectWorkspace(created.project.id).chatMessages.length, 0);

    // "+ Case" auto-placement (ecart canonique) : planche BD pleine -> scission, aucun chevauchement
    const autoProject = storage.createProject({ title: 'Placement Auto', format: 'bd' });
    const autoPageId = autoProject.pages[0].id;
    const beforeAuto = autoProject.panels.filter((p) => p.pageId === autoPageId);
    const addedPanel = storage.createPanel(autoPageId, { autoPlace: true });
    const afterAuto = storage.getProjectWorkspace(autoProject.project.id);
    const afterPanels = afterAuto.panels.filter((p) => p.pageId === autoPageId);
    assert.equal(afterPanels.length, beforeAuto.length + 1);
    assert.ok(afterPanels.some((p) => p.id === addedPanel.id));
    const overlapsAny = afterPanels.some(
      (p) =>
        p.id !== addedPanel.id &&
        addedPanel.x < p.x + p.w &&
        addedPanel.x + addedPanel.w > p.x &&
        addedPanel.y < p.y + p.h &&
        addedPanel.y + addedPanel.h > p.y
    );
    assert.equal(overlapsAny, false);
    const GAP_BD = 1.5; // gouttiere BD 24px / 1654 -> 1.5 arrondi (fixedGapPctForPage)
    const hasCanonicalNeighbour = afterPanels.some((p) => {
      if (p.id === addedPanel.id) return false;
      const yOverlap =
        Math.min(addedPanel.y + addedPanel.h, p.y + p.h) - Math.max(addedPanel.y, p.y) > 1.5;
      const xOverlap =
        Math.min(addedPanel.x + addedPanel.w, p.x + p.w) - Math.max(addedPanel.x, p.x) > 1.5;
      const dx = Math.max(p.x - (addedPanel.x + addedPanel.w), addedPanel.x - (p.x + p.w));
      const dy = Math.max(p.y - (addedPanel.y + addedPanel.h), addedPanel.y - (p.y + p.h));
      return (yOverlap && Math.abs(dx - GAP_BD) <= 0.2) || (xOverlap && Math.abs(dy - GAP_BD) <= 0.2);
    });
    assert.ok(hasCanonicalNeighbour);
    storage.deleteProject(autoProject.project.id);

    // Clean delete cascades
    storage.deleteProject(created.project.id);
    assert.equal(storage.getProjectWorkspace(created.project.id), null);
  } finally {
    storage.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
