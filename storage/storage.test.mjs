import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { deflateSync } from 'node:zlib';
import { createStorage } from './db.mjs';
import { DatabaseSync } from 'node:sqlite';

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

test('heal au démarrage : réglages comfyui legacy (blob SDXL, sans defaultWorkflowId) → blob retiré + défaut = 1er workflow sans référence', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'abs-comics-heal-'));
  const dataDir = path.join(tmpRoot, 'data');
  const imagesDir = path.join(tmpRoot, 'images');
  const workflowsDir = path.join(tmpRoot, 'workflows');
  const seedDir = path.join(process.cwd(), 'seed-assets');
  fs.mkdirSync(workflowsDir, { recursive: true });
  // Un seul workflow génération (sans LoadImage) dans le dossier de test.
  fs.copyFileSync(
    path.join(process.cwd(), 'workflows', 'qwen-21-turbo-gen.json'),
    path.join(workflowsDir, 'qwen-21-turbo-gen.json')
  );

  // Pré-crée la base avec l'ancienne ligne comfyui (blob graphe SDXL inline,
  // aucun defaultWorkflowId) — état des installations d'avant la bibliothèque.
  fs.mkdirSync(dataDir, { recursive: true });
  const legacy = {
    endpoint: 'http://127.0.0.1:8188',
    baseResolution: 1024,
    workflow: { '4': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'sd_xl_base_1.0.safetensors' } } },
  };
  const pre = new DatabaseSync(path.join(dataDir, 'absolute-comics.sqlite'));
  pre.exec('CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL)');
  pre.prepare('INSERT INTO app_settings (key, value_json, updated_at) VALUES (?, ?, ?)').run(
    'comfyui',
    JSON.stringify(legacy),
    new Date().toISOString()
  );
  pre.close();

  const storage = createStorage({ rootDir: tmpRoot, dataDir, imagesDir, workflowsDir, seedDir });
  try {
    const comfy = storage.getSettings().comfyui;
    assert.equal(comfy.workflow, undefined);
    assert.equal(comfy.defaultWorkflowId, 'qwen-21-turbo-gen');
    // Le reste des réglages persistés est conservé.
    assert.equal(comfy.endpoint, 'http://127.0.0.1:8188');
  } finally {
    storage.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('heal au démarrage : defaultWorkflowId périmé (workflow supprimé) → remplacé par le défaut résolu', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'abs-comics-heal2-'));
  const dataDir = path.join(tmpRoot, 'data');
  const imagesDir = path.join(tmpRoot, 'images');
  const workflowsDir = path.join(tmpRoot, 'workflows');
  const seedDir = path.join(process.cwd(), 'seed-assets');
  fs.mkdirSync(workflowsDir, { recursive: true });
  fs.copyFileSync(
    path.join(process.cwd(), 'workflows', 'qwen-21-turbo-gen.json'),
    path.join(workflowsDir, 'qwen-21-turbo-gen.json')
  );

  fs.mkdirSync(dataDir, { recursive: true });
  const stale = { endpoint: 'http://127.0.0.1:8188', defaultWorkflowId: 'sdxl-txt2img' };
  const pre = new DatabaseSync(path.join(dataDir, 'absolute-comics.sqlite'));
  pre.exec('CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL)');
  pre.prepare('INSERT INTO app_settings (key, value_json, updated_at) VALUES (?, ?, ?)').run(
    'comfyui',
    JSON.stringify(stale),
    new Date().toISOString()
  );
  pre.close();

  const storage = createStorage({ rootDir: tmpRoot, dataDir, imagesDir, workflowsDir, seedDir });
  try {
    const comfy = storage.getSettings().comfyui;
    assert.equal(comfy.defaultWorkflowId, 'qwen-21-turbo-gen');
    assert.equal(comfy.endpoint, 'http://127.0.0.1:8188');
  } finally {
    storage.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('panel compositing layers: persist, sanitize, resolve media paths, and strip on media delete', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'abs-comics-layers-'));
  const dataDir = path.join(tmpRoot, 'data');
  const imagesDir = path.join(tmpRoot, 'images');
  const seedDir = path.join(process.cwd(), 'seed-assets');

  const storage = createStorage({ rootDir: tmpRoot, dataDir, imagesDir, seedDir });

  try {
    const created = storage.createProject({ title: 'Projet Couches', format: 'bd' });
    const pageId = created.pages[0].id;
    const panelId = created.panels[0].id;

    const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const bg = storage.saveMediaAsset({
      projectId: created.project.id,
      pageNumber: 1,
      title: 'Fond',
      buffer: fakePng,
      mimeType: 'image/png',
    });
    const perso = storage.saveMediaAsset({
      projectId: created.project.id,
      pageNumber: 1,
      title: 'Personnage transparent',
      buffer: fakePng,
      mimeType: 'image/png',
    });

    // 1. Add layers: valid entries kept, invalid dropped, numbers clamped.
    const withLayers = storage.updatePanel(panelId, {
      mediaId: bg.id,
      imageLayers: [
        { mediaId: perso.id, fit: 'contain', zoom: 1.6, offsetX: -30, offsetY: 12 },
        { mediaId: '', zoom: 2 }, // invalid: dropped
        { mediaId: perso.id, zoom: 999, offsetX: 9999 }, // clamped + dedup id-safe
      ],
    });
    assert.equal(withLayers.imageLayers.length, 2);
    assert.equal(withLayers.imageLayers[0].zoom, 1.6);
    assert.equal(withLayers.imageLayers[1].zoom, 4); // LAYER_ZOOM_MAX
    assert.equal(withLayers.imageLayers[1].offsetX, 260); // LAYER_OFFSET_LIMIT
    assert.ok(withLayers.imageLayers[0].id);

    // 2. Workspace resolves mediaPath per layer, array order preserved.
    const ws = storage.getProjectWorkspace(created.project.id);
    const wsPanel = ws.panels.find((p) => p.id === panelId);
    assert.equal(wsPanel.imageLayers.length, 2);
    assert.ok(wsPanel.imageLayers[0].mediaPath.startsWith('./images/projet-couches/'));
    assert.equal(wsPanel.imageLayers[0].mediaTitle, 'Personnage transparent');

    // 3. Round-trip: second update keeps stored layers when patch omits them.
    const kept = storage.updatePanel(panelId, { scriptText: 'toujours là' });
    assert.equal(kept.imageLayers.length, 2);

    // 4. Reorder (array order = stacking order).
    const reordered = storage.updatePanel(panelId, {
      imageLayers: [withLayers.imageLayers[1], withLayers.imageLayers[0]],
    });
    assert.equal(reordered.imageLayers[0].zoom, 4);

    // 5. Deleting a media strips it from image_layers (and clears base ref).
    storage.deleteMediaAsset(perso.id);
    const afterDelete = storage.getProjectWorkspace(created.project.id);
    const cleaned = afterDelete.panels.find((p) => p.id === panelId);
    assert.equal(cleaned.imageLayers.length, 0);
    assert.equal(cleaned.mediaId, bg.id); // base ref untouched (it was bg, not perso)

    // 6. createPanel accepts imageLayers.
    const newPanel = storage.createPanel(pageId, {
      x: 4, y: 4, w: 30, h: 30,
      imageLayers: [{ mediaId: bg.id, zoom: 0.5 }],
    });
    assert.equal(newPanel.imageLayers.length, 1);
    assert.equal(newPanel.imageLayers[0].zoom, 0.5); // not clamped up (>= min)
  } finally {
    storage.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('transparent PNG round-trips byte-for-byte (alpha preserved, no re-encode)', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'abs-comics-png-'));
  const storage = createStorage({
    rootDir: tmpRoot,
    dataDir: path.join(tmpRoot, 'data'),
    imagesDir: path.join(tmpRoot, 'images'),
    seedDir: path.join(process.cwd(), 'seed-assets'),
  });

  try {
    const created = storage.createProject({ title: 'PNG Alpha', format: 'bd' });

    // Minimal valid 2x2 RGBA PNG with two transparent pixels (alpha 0) and two
    // opaque red pixels — built here so no fixture file is needed.
    const crcTable = new Int32Array(256).map((_, n) => {
      let c = n;
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      return c;
    });
    const crc32 = (buf) => {
      let c = 0xffffffff;
      for (const byte of buf) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
      return (c ^ 0xffffffff) >>> 0;
    };
    const chunk = (type, data) => {
      const len = Buffer.alloc(4);
      len.writeUInt32BE(data.length);
      const body = Buffer.concat([Buffer.from(type), data]);
      const crc = Buffer.alloc(4);
      crc.writeUInt32BE(crc32(body));
      return Buffer.concat([len, body, crc]);
    };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(2, 0); // width
    ihdr.writeUInt32BE(2, 4); // height
    ihdr[8] = 8; // bit depth
    ihdr[9] = 6; // color type RGBA
    // Raw scanlines (filter 0): red-opaque, transparent, transparent, red-opaque
    const raw = Buffer.from([
      0, 255, 0, 0, 255, 0, 0, 0, 0,
      0, 0, 0, 0, 0, 255, 0, 0, 255,
    ]);

    const png = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk('IHDR', ihdr),
      chunk('IDAT', deflateSync(raw)),
      chunk('IEND', Buffer.alloc(0)),
    ]);

    const asset = storage.saveMediaAsset({
      projectId: created.project.id,
      pageNumber: 1,
      title: 'Coupe alpha',
      buffer: png,
      mimeType: 'image/png',
      fileName: 'cutout.png',
    });

    assert.ok(asset.relativePath.endsWith('.png'));
    const onDisk = fs.readFileSync(
      path.join(tmpRoot, 'images', 'png-alpha', path.basename(asset.relativePath))
    );
    assert.deepEqual(onDisk, png); // byte-for-byte: alpha channel untouched
  } finally {
    storage.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
