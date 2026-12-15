import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { getFormatPreset, buildGridPanels } from '../shared/formats.mjs';
import { computeNewPanelPlacement, fixedGapPctForPage } from '../shared/panel-geometry.mjs';
import {
  parsePanelLayers,
  formatPanelLayers,
  removeLayerByMediaId,
} from '../shared/panel-layers.mjs';
import {
  slugifyProjectName,
  buildRelativeMediaPath,
  parseExtensionFromMimeOrName,
} from '../shared/media-naming.mjs';
import {
  parseWorkflowDocument,
  buildWorkflowDocument,
  detectWorkflowMapping,
} from '../shared/comfy-workflow.mjs';

const DEFAULT_SETTINGS = {
  llm: {
    endpoint: 'http://localhost:11434/v1',
    apiKey: '',
    model: 'llama3.1:8b',
    temperature: 0.7,
    vision: 'auto',
  },
  comfyui: {
    endpoint: 'http://127.0.0.1:8188',
    baseResolution: 1024,
    negativePrompt:
      'blurry, lowres, speech bubble, text, watermark, signature, extra limbs, deformed anatomy',
    defaultWorkflowId: 'qwen-21-turbo-gen',
    defaultI2iWorkflowId: '',
  },
};

export function createStorage({
  rootDir,
  dataDir,
  imagesDir,
  seedDir,
  workflowsDir,
  bundledWorkflowsDir,
} = {}) {
  const baseRoot = rootDir || process.cwd();
  const resolvedDataDir = dataDir || path.join(baseRoot, 'data');
  const resolvedImagesDir = imagesDir || path.join(baseRoot, 'images');
  const resolvedSeedDir = seedDir || path.join(baseRoot, 'seed-assets');
  const resolvedWorkflowsDir = workflowsDir || path.join(baseRoot, 'workflows');

  fs.mkdirSync(resolvedDataDir, { recursive: true });
  fs.mkdirSync(resolvedImagesDir, { recursive: true });

  const dbPath = path.join(resolvedDataDir, 'absolute-comics.sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA journal_mode = WAL;');

  initSchema(db);
  seedDefaultsIfNeeded(db, { baseRoot, imagesDir: resolvedImagesDir, seedDir: resolvedSeedDir });

  function nowIso() {
    return new Date().toISOString();
  }

  function newId(prefix) {
    return `${prefix}_${crypto.randomUUID().slice(0, 12)}`;
  }

  function resolveUniqueSlug(title) {
    const base = slugifyProjectName(title);
    let candidate = base;
    let index = 2;
    const stmt = db.prepare('SELECT 1 FROM projects WHERE slug = ?');
    while (stmt.get(candidate)) {
      candidate = `${base}-${index}`;
      index += 1;
    }
    return candidate;
  }

  function listProjects() {
    const rows = db
      .prepare(
        `SELECT p.*,
          (SELECT COUNT(*) FROM chapters c WHERE c.project_id = p.id) AS chapter_count,
          (SELECT COUNT(*) FROM pages pg JOIN chapters c ON pg.chapter_id = c.id WHERE c.project_id = p.id) AS page_count,
          (SELECT COUNT(*) FROM panels pn JOIN pages pg ON pn.page_id = pg.id JOIN chapters c ON pg.chapter_id = c.id WHERE c.project_id = p.id) AS panel_count,
          (SELECT m.relative_path FROM media_assets m WHERE m.id = p.cover_media_id) AS cover_path,
          (SELECT m.relative_path FROM media_assets m WHERE m.project_id = p.id ORDER BY m.created_at ASC LIMIT 1) AS first_media_path
        FROM projects p
        ORDER BY p.updated_at DESC`
      )
      .all();

    return rows.map((row) => ({
      ...mapProjectRow(row),
      chapterCount: row.chapter_count,
      pageCount: row.page_count,
      panelCount: row.panel_count,
      coverPath: row.cover_path || row.first_media_path || null,
    }));
  }

  function getProjectWorkspace(projectId) {
    const projectRow = db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
    if (!projectRow) return null;

    const chapters = db
      .prepare('SELECT * FROM chapters WHERE project_id = ? ORDER BY sort_order ASC, created_at ASC')
      .all(projectId)
      .map(mapChapterRow);

    const pages = db
      .prepare(
        `SELECT pg.* FROM pages pg
         JOIN chapters c ON pg.chapter_id = c.id
         WHERE c.project_id = ?
         ORDER BY c.sort_order ASC, pg.page_number ASC`
      )
      .all(projectId)
      .map(mapPageRow);

    const panels = db
      .prepare(
        `SELECT pn.*, m.relative_path AS media_path, m.title AS media_title
         FROM panels pn
         JOIN pages pg ON pn.page_id = pg.id
         JOIN chapters c ON pg.chapter_id = c.id
         LEFT JOIN media_assets m ON pn.media_id = m.id
         WHERE c.project_id = ?
         ORDER BY pn.sort_order ASC`
      )
      .all(projectId)
      .map(mapPanelRow);

    const mediaAssets = db
      .prepare(
        'SELECT * FROM media_assets WHERE project_id = ? ORDER BY page_number ASC, seq_number ASC, created_at DESC'
      )
      .all(projectId)
      .map(mapMediaRow);

    // Resolve each compositing layer's media path (and title) so the renderer
    // can display layers without extra round-trips.
    const assetById = new Map(mediaAssets.map((asset) => [asset.id, asset]));
    for (const panel of panels) {
      if (panel.imageLayers.length > 0) {
        panel.imageLayers = panel.imageLayers.map((layer) => {
          const asset = assetById.get(layer.mediaId);
          return {
            ...layer,
            mediaPath: asset ? asset.relativePath : null,
            mediaTitle: asset ? asset.title : null,
          };
        });
      }
    }

    const bubbles = db
      .prepare(
        `SELECT b.* FROM bubbles b
         JOIN pages pg ON b.page_id = pg.id
         JOIN chapters c ON pg.chapter_id = c.id
         WHERE c.project_id = ?
         ORDER BY b.sort_order ASC`
      )
      .all(projectId)
      .map(mapBubbleRow);

    const chatMessages = db
      .prepare('SELECT * FROM chat_messages WHERE project_id = ? ORDER BY created_at ASC')
      .all(projectId)
      .map(mapChatRow);

    return {
      project: mapProjectRow(projectRow),
      chapters,
      pages,
      panels,
      bubbles,
      mediaAssets,
      chatMessages,
    };
  }

  function createProject({ title, format = 'bd', synopsis = '', templateId } = {}) {
    const cleanTitle = String(title || '').trim();
    if (!cleanTitle) {
      throw new Error('Le titre du projet est requis.');
    }

    const preset = getFormatPreset(format);
    const projectId = newId('prj');
    const slug = resolveUniqueSlug(cleanTitle);
    const ts = nowIso();

    db.prepare(
      `INSERT INTO projects (
        id, slug, title, format, reading_direction, page_width, page_height,
        margin, gutter, grayscale, screentone, synopsis, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      projectId,
      slug,
      cleanTitle,
      preset.id,
      preset.readingDirection,
      preset.pageWidth,
      preset.pageHeight,
      preset.margin,
      preset.gutter,
      preset.grayscale ? 1 : 0,
      preset.screentone ? 1 : 0,
      String(synopsis || '').trim(),
      ts,
      ts
    );

    const projectImageDir = path.join(resolvedImagesDir, slug);
    fs.mkdirSync(projectImageDir, { recursive: true });

    const chapterTitle = preset.id === 'webtoon' ? 'Épisode 1' : 'Chapitre 1';
    const chapter = createChapter(projectId, { title: chapterTitle, synopsis: '' });
    const defaultTpl =
      templateId ||
      (preset.id === 'webtoon'
        ? 'webtoon_scroll'
        : preset.id === 'manga'
        ? 'manga_dynamic'
        : 'grid_2x2');

    createPage(chapter.id, {
      title: preset.id === 'webtoon' ? 'Épisode 1 — Bandeau' : 'Planche 1',
      templateId: defaultTpl,
    });

    return getProjectWorkspace(projectId);
  }

  function updateProject(projectId, patch = {}) {
    const existing = db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
    if (!existing) throw new Error('Projet introuvable.');

    const title = patch.title !== undefined ? String(patch.title).trim() || existing.title : existing.title;
    const formatChanged = patch.format !== undefined && patch.format !== existing.format;
    const preset = getFormatPreset(
      patch.format !== undefined ? patch.format : existing.format
    );
    const format = preset.id;
    const readingDirection =
      patch.readingDirection !== undefined
        ? patch.readingDirection
        : formatChanged
        ? preset.readingDirection
        : existing.reading_direction;
    const pageWidth =
      patch.pageWidth !== undefined
        ? Number(patch.pageWidth)
        : formatChanged
        ? preset.pageWidth
        : existing.page_width;
    const pageHeight =
      patch.pageHeight !== undefined
        ? Number(patch.pageHeight)
        : formatChanged
        ? preset.pageHeight
        : existing.page_height;
    const margin =
      patch.margin !== undefined
        ? Number(patch.margin)
        : formatChanged
        ? preset.margin
        : existing.margin;
    const gutter =
      patch.gutter !== undefined
        ? Number(patch.gutter)
        : formatChanged
        ? preset.gutter
        : existing.gutter;
    const grayscale =
      patch.grayscale !== undefined
        ? patch.grayscale
          ? 1
          : 0
        : formatChanged
        ? preset.grayscale
          ? 1
          : 0
        : existing.grayscale;
    const screentone =
      patch.screentone !== undefined
        ? patch.screentone
          ? 1
          : 0
        : formatChanged
        ? preset.screentone
          ? 1
          : 0
        : existing.screentone;
    const synopsis = patch.synopsis !== undefined ? String(patch.synopsis) : existing.synopsis;
    const coverMediaId =
      patch.coverMediaId !== undefined ? patch.coverMediaId : existing.cover_media_id;

    db.prepare(
      `UPDATE projects SET
        title = ?, format = ?, reading_direction = ?, page_width = ?, page_height = ?,
        margin = ?, gutter = ?, grayscale = ?, screentone = ?, synopsis = ?,
        cover_media_id = ?, updated_at = ?
      WHERE id = ?`
    ).run(
      title,
      format,
      readingDirection,
      pageWidth,
      pageHeight,
      margin,
      gutter,
      grayscale,
      screentone,
      synopsis,
      coverMediaId,
      nowIso(),
      projectId
    );

    if (formatChanged) {
      db.prepare(
        `UPDATE pages SET page_width = ?, page_height = ?, margin = ?, gutter = ?
         WHERE chapter_id IN (SELECT id FROM chapters WHERE project_id = ?)`
      ).run(pageWidth, pageHeight, margin, gutter, projectId);
    }

    return getProjectWorkspace(projectId);
  }

  function deleteProject(projectId) {
    const existing = db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
    if (!existing) return { deleted: false };
    db.prepare('DELETE FROM projects WHERE id = ?').run(projectId);
    const dir = path.join(resolvedImagesDir, existing.slug);
    if (fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    return { deleted: true };
  }

  function touchProjectByChapter(chapterId) {
    db.prepare(
      `UPDATE projects SET updated_at = ?
       WHERE id = (SELECT project_id FROM chapters WHERE id = ?)`
    ).run(nowIso(), chapterId);
  }

  function touchProjectByPage(pageId) {
    db.prepare(
      `UPDATE projects SET updated_at = ?
       WHERE id = (
         SELECT c.project_id FROM pages pg
         JOIN chapters c ON pg.chapter_id = c.id
         WHERE pg.id = ?
       )`
    ).run(nowIso(), pageId);
  }

  function createChapter(projectId, { title = 'Nouveau chapitre', synopsis = '' } = {}) {
    const row = db
      .prepare('SELECT COALESCE(MAX(sort_order), 0) AS max_order FROM chapters WHERE project_id = ?')
      .get(projectId);
    const id = newId('chp');
    const sortOrder = (row?.max_order || 0) + 1;
    const ts = nowIso();
    db.prepare(
      'INSERT INTO chapters (id, project_id, title, sort_order, synopsis, created_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(id, projectId, String(title).trim() || `Chapitre ${sortOrder}`, sortOrder, synopsis, ts);
    db.prepare('UPDATE projects SET updated_at = ? WHERE id = ?').run(ts, projectId);
    return mapChapterRow(db.prepare('SELECT * FROM chapters WHERE id = ?').get(id));
  }

  function updateChapter(chapterId, patch = {}) {
    const existing = db.prepare('SELECT * FROM chapters WHERE id = ?').get(chapterId);
    if (!existing) throw new Error('Chapitre introuvable.');
    const title = patch.title !== undefined ? String(patch.title).trim() || existing.title : existing.title;
    const synopsis = patch.synopsis !== undefined ? String(patch.synopsis) : existing.synopsis;
    db.prepare('UPDATE chapters SET title = ?, synopsis = ? WHERE id = ?').run(
      title,
      synopsis,
      chapterId
    );
    touchProjectByChapter(chapterId);
    return mapChapterRow(db.prepare('SELECT * FROM chapters WHERE id = ?').get(chapterId));
  }

  function deleteChapter(chapterId) {
    const existing = db.prepare('SELECT * FROM chapters WHERE id = ?').get(chapterId);
    if (!existing) return { deleted: false };
    db.prepare('DELETE FROM chapters WHERE id = ?').run(chapterId);
    db.prepare('UPDATE projects SET updated_at = ? WHERE id = ?').run(nowIso(), existing.project_id);
    return { deleted: true };
  }

  function createPage(chapterId, { title, templateId = 'grid_2x2', notes = '' } = {}) {
    const chapter = db.prepare('SELECT * FROM chapters WHERE id = ?').get(chapterId);
    if (!chapter) throw new Error('Chapitre introuvable.');
    const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(chapter.project_id);

    const maxRow = db
      .prepare(
        `SELECT COALESCE(MAX(pg.page_number), 0) AS max_num
         FROM pages pg JOIN chapters c ON pg.chapter_id = c.id
         WHERE c.project_id = ?`
      )
      .get(project.id);

    const pageNumber = (maxRow?.max_num || 0) + 1;
    const id = newId('pag');
    const cleanTitle =
      String(title || '').trim() ||
      (project.format === 'webtoon' ? `Épisode — Bandeau ${pageNumber}` : `Planche ${pageNumber}`);

    db.prepare(
      `INSERT INTO pages (
        id, chapter_id, page_number, title, notes, page_width, page_height, margin, gutter, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      chapterId,
      pageNumber,
      cleanTitle,
      notes,
      project.page_width,
      project.page_height,
      project.margin,
      project.gutter,
      nowIso()
    );

    if (templateId) {
      applyTemplateToPage(id, templateId, { preserveScripts: false });
    }
    touchProjectByChapter(chapterId);
    return mapPageRow(db.prepare('SELECT * FROM pages WHERE id = ?').get(id));
  }

  function updatePage(pageId, patch = {}) {
    const existing = db.prepare('SELECT * FROM pages WHERE id = ?').get(pageId);
    if (!existing) throw new Error('Planche introuvable.');
    const title = patch.title !== undefined ? String(patch.title).trim() || existing.title : existing.title;
    const notes = patch.notes !== undefined ? String(patch.notes) : existing.notes;
    const pageWidth = patch.pageWidth !== undefined ? Number(patch.pageWidth) : existing.page_width;
    const pageHeight = patch.pageHeight !== undefined ? Number(patch.pageHeight) : existing.page_height;
    const margin = patch.margin !== undefined ? Number(patch.margin) : existing.margin;
    const gutter = patch.gutter !== undefined ? Number(patch.gutter) : existing.gutter;

    db.prepare(
      'UPDATE pages SET title = ?, notes = ?, page_width = ?, page_height = ?, margin = ?, gutter = ? WHERE id = ?'
    ).run(title, notes, pageWidth, pageHeight, margin, gutter, pageId);
    touchProjectByPage(pageId);
    return mapPageRow(db.prepare('SELECT * FROM pages WHERE id = ?').get(pageId));
  }

  function deletePage(pageId) {
    const existing = db.prepare('SELECT * FROM pages WHERE id = ?').get(pageId);
    if (!existing) return { deleted: false };
    touchProjectByPage(pageId);
    db.prepare('DELETE FROM pages WHERE id = ?').run(pageId);
    return { deleted: true };
  }

  function restorePageSnapshot(pageId, snapshot = {}) {
    const pageRow = db.prepare('SELECT * FROM pages WHERE id = ?').get(pageId);
    if (!pageRow) throw new Error('Planche introuvable.');
    const chapter = db.prepare('SELECT * FROM chapters WHERE id = ?').get(pageRow.chapter_id);
    const projectId = chapter?.project_id || null;

    const snapPage = snapshot?.page || {};
    const snapPanels = Array.isArray(snapshot?.panels) ? snapshot.panels : [];
    const snapBubbles = Array.isArray(snapshot?.bubbles) ? snapshot.bubbles : [];

    const existingMediaIds = new Set(
      projectId
        ? db
            .prepare('SELECT id FROM media_assets WHERE project_id = ?')
            .all(projectId)
            .map((r) => r.id)
        : []
    );

    db.exec('BEGIN');
    try {
      db.prepare(
        'UPDATE pages SET title = ?, notes = ?, page_width = ?, page_height = ?, margin = ?, gutter = ? WHERE id = ?'
      ).run(
        snapPage.title ?? pageRow.title,
        snapPage.notes ?? pageRow.notes,
        Number(snapPage.pageWidth) || pageRow.page_width,
        Number(snapPage.pageHeight) || pageRow.page_height,
        snapPage.margin !== undefined ? Number(snapPage.margin) : pageRow.margin,
        snapPage.gutter !== undefined ? Number(snapPage.gutter) : pageRow.gutter,
        pageId
      );

      db.prepare('DELETE FROM bubbles WHERE page_id = ?').run(pageId);
      db.prepare('DELETE FROM panels WHERE page_id = ?').run(pageId);

      const insertPanel = db.prepare(
        `INSERT INTO panels (
          id, page_id, sort_order, x, y, w, h,
          clip_polygon, edge_curves, edge_modes, corner_radii,
          border_width, border_radius, script_text, image_prompt, negative_prompt,
          media_id, media_anchor, image_fit, image_zoom, image_offset_x, image_offset_y,
          image_layers, seed
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );

      const validPanelIds = new Set();
      for (let i = 0; i < snapPanels.length; i += 1) {
        const p = snapPanels[i];
        const pid = String(p?.id || newId('pnl'));
        validPanelIds.add(pid);
        const safeMediaId = p?.mediaId && existingMediaIds.has(p.mediaId) ? p.mediaId : null;
        const safeLayers = Array.isArray(p?.imageLayers)
          ? p.imageLayers.filter((l) => l && existingMediaIds.has(l.mediaId))
          : [];
        insertPanel.run(
          pid,
          pageId,
          Number(p?.sortOrder) || i + 1,
          Number(p?.x) || 0,
          Number(p?.y) || 0,
          Number(p?.w) || 20,
          Number(p?.h) || 20,
          p?.clipPolygon || null,
          p?.edgeCurves || null,
          p?.edgeModes || null,
          p?.cornerRadii || null,
          Number(p?.borderWidth ?? 2.5),
          Number(p?.borderRadius ?? 2),
          String(p?.scriptText || ''),
          String(p?.imagePrompt || ''),
          String(p?.negativePrompt || ''),
          safeMediaId,
          p?.mediaAnchor || 'free',
          p?.imageFit || 'cover',
          Number(p?.imageZoom ?? 1),
          Number(p?.imageOffsetX ?? 0),
          Number(p?.imageOffsetY ?? 0),
          formatPanelLayers(safeLayers),
          p?.seed ?? null
        );
      }

      const insertBubble = db.prepare(
        `INSERT INTO bubbles (
          id, page_id, panel_id, type, speaker, text,
          x, y, w, h, tail_x, tail_y, font_size, align, sort_order,
          position_locked, tail_style
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );

      for (let i = 0; i < snapBubbles.length; i += 1) {
        const b = snapBubbles[i];
        const bid = String(b?.id || newId('bbl'));
        const safePanelId = b?.panelId && validPanelIds.has(b.panelId) ? b.panelId : null;
        insertBubble.run(
          bid,
          pageId,
          safePanelId,
          b?.type || 'speech',
          String(b?.speaker || ''),
          String(b?.text || ''),
          Number(b?.x) || 0,
          Number(b?.y) || 0,
          Number(b?.w) || 20,
          Number(b?.h) || 12,
          Number(b?.tailX) || 0,
          Number(b?.tailY) || 0,
          Number(b?.fontSize ?? 15),
          b?.align || 'center',
          Number(b?.sortOrder) || i + 1,
          b?.positionLocked ? 1 : 0,
          b?.tailStyle === 'curved' ? 'curved' : 'straight'
        );
      }

      touchProjectByPage(pageId);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    const updatedPage = mapPageRow(db.prepare('SELECT * FROM pages WHERE id = ?').get(pageId));
    const panels = db
      .prepare('SELECT * FROM panels WHERE page_id = ? ORDER BY sort_order ASC')
      .all(pageId)
      .map(mapPanelRow);
    const bubbles = db
      .prepare('SELECT * FROM bubbles WHERE page_id = ? ORDER BY sort_order ASC')
      .all(pageId)
      .map(mapBubbleRow);

    return { page: updatedPage, panels, bubbles };
  }

  function applyTemplateToPage(pageId, templateId, { preserveScripts = true } = {}) {
    const page = db.prepare('SELECT * FROM pages WHERE id = ?').get(pageId);
    if (!page) throw new Error('Planche introuvable.');
    const project = db
      .prepare(
        `SELECT p.* FROM projects p
         JOIN chapters c ON c.project_id = p.id
         WHERE c.id = ?`
      )
      .get(page.chapter_id);

    const existingPanels = preserveScripts
      ? db.prepare('SELECT * FROM panels WHERE page_id = ? ORDER BY sort_order ASC').all(pageId)
      : [];

    const gutterPct = Math.max(0.8, (page.gutter / Math.max(400, page.page_width)) * 100);
    const rects = buildGridPanels(templateId, project.reading_direction, gutterPct);

    db.prepare('DELETE FROM panels WHERE page_id = ?').run(pageId);

    const insertStmt = db.prepare(
      `INSERT INTO panels (
        id, page_id, sort_order, x, y, w, h, clip_polygon, edge_curves, edge_modes, corner_radii,
        border_width, border_radius,
        script_text, image_prompt, negative_prompt, media_id, media_anchor,
        image_fit, image_zoom, image_offset_x, image_offset_y, image_layers, seed
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    rects.forEach((rect, idx) => {
      const prev = existingPanels[idx];
      insertStmt.run(
        newId('pnl'),
        pageId,
        rect.sortOrder,
        rect.x,
        rect.y,
        rect.w,
        rect.h,
        rect.clipPolygon || null,
        rect.edgeCurves || null,
        prev ? prev.edge_modes : null,
        prev ? prev.corner_radii : null,
        prev ? prev.border_width : 2.5,
        prev ? prev.border_radius : 2,
        prev ? prev.script_text : '',
        prev ? prev.image_prompt : '',
        prev ? prev.negative_prompt : '',
        prev ? prev.media_id : null,
        prev ? prev.media_anchor || 'free' : 'free',
        prev ? prev.image_fit : 'cover',
        prev ? prev.image_zoom : 1,
        prev ? prev.image_offset_x : 0,
        prev ? prev.image_offset_y : 0,
        prev ? formatPanelLayers(parsePanelLayers(prev.image_layers)) : '[]',
        prev ? prev.seed : null
      );
    });

    touchProjectByPage(pageId);
    return db
      .prepare(
        `SELECT pn.*, m.relative_path AS media_path, m.title AS media_title
         FROM panels pn LEFT JOIN media_assets m ON pn.media_id = m.id
         WHERE pn.page_id = ? ORDER BY pn.sort_order ASC`
      )
      .all(pageId)
      .map(mapPanelRow);
  }

  function createPanel(pageId, panelData = {}) {
    // "+ Case" : placer la nouvelle case dans un emplacement libre a un ecart
    // canonique des voisines (elle participe alors au redimensionnement
    // dynamique a ecart fixe des sa creation) ; a defaut, scinder la plus
    // grande case existante (splitPanel applique le meme ecart canonique).
    if (panelData.autoPlace) {
      const pageRow = db
        .prepare('SELECT gutter, page_width FROM pages WHERE id = ?')
        .get(pageId);
      if (!pageRow) throw new Error('Page introuvable.');
      const rects = db
        .prepare('SELECT id, x, y, w, h FROM panels WHERE page_id = ? ORDER BY sort_order ASC')
        .all(pageId);
      const placement = computeNewPanelPlacement(rects, fixedGapPctForPage(pageRow));
      if (placement) {
        return createPanel(pageId, { ...panelData, autoPlace: false, ...placement });
      }
      if (rects.length > 0) {
        const largest = rects.reduce((a, p) => (p.w * p.h > a.w * a.h ? p : a), rects[0]);
        return splitPanel(largest.id, largest.w >= largest.h ? 'vertical' : 'horizontal');
      }
      return createPanel(pageId, { ...panelData, autoPlace: false, x: 0, y: 0, w: 100, h: 100 });
    }

    const maxRow = db
      .prepare('SELECT COALESCE(MAX(sort_order), 0) AS max_order FROM panels WHERE page_id = ?')
      .get(pageId);
    const sortOrder = panelData.sortOrder ?? (maxRow?.max_order || 0) + 1;
    const id = newId('pnl');

    db.prepare(
      `INSERT INTO panels (
        id, page_id, sort_order, x, y, w, h, clip_polygon, edge_curves, edge_modes, corner_radii,
        border_width, border_radius,
        script_text, image_prompt, negative_prompt, media_id, media_anchor,
        image_fit, image_zoom, image_offset_x, image_offset_y, image_layers, seed
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      pageId,
      sortOrder,
      Number(panelData.x ?? 8),
      Number(panelData.y ?? 8),
      Number(panelData.w ?? 42),
      Number(panelData.h ?? 34),
      panelData.clipPolygon ?? null,
      panelData.edgeCurves ?? null,
      panelData.edgeModes ?? null,
      panelData.cornerRadii ?? null,
      Number(panelData.borderWidth ?? 2.5),
      Number(panelData.borderRadius ?? 2),
      String(panelData.scriptText ?? ''),
      String(panelData.imagePrompt ?? ''),
      String(panelData.negativePrompt ?? ''),
      panelData.mediaId ?? null,
      panelData.mediaAnchor || 'free',
      panelData.imageFit || 'cover',
      Number(panelData.imageZoom ?? 1),
      Number(panelData.imageOffsetX ?? 0),
      Number(panelData.imageOffsetY ?? 0),
      formatPanelLayers(panelData.imageLayers),
      panelData.seed ?? null
    );

    touchProjectByPage(pageId);
    return mapPanelRow(
      db
        .prepare(
          `SELECT pn.*, m.relative_path AS media_path, m.title AS media_title
           FROM panels pn LEFT JOIN media_assets m ON pn.media_id = m.id
           WHERE pn.id = ?`
        )
        .get(id)
    );
  }

  function updatePanel(panelId, patch = {}) {
    const existing = db.prepare('SELECT * FROM panels WHERE id = ?').get(panelId);
    if (!existing) throw new Error('Case introuvable.');

    const nextAnchor = patch.mediaAnchor !== undefined ? patch.mediaAnchor : existing.media_anchor || 'free';
    const nextOffsetX =
      nextAnchor === 'center'
        ? 0
        : patch.imageOffsetX !== undefined
        ? Number(patch.imageOffsetX)
        : existing.image_offset_x;
    const nextOffsetY =
      nextAnchor === 'center'
        ? 0
        : patch.imageOffsetY !== undefined
        ? Number(patch.imageOffsetY)
        : existing.image_offset_y;

    const fields = {
      sort_order: patch.sortOrder !== undefined ? Number(patch.sortOrder) : existing.sort_order,
      x: patch.x !== undefined ? Number(patch.x) : existing.x,
      y: patch.y !== undefined ? Number(patch.y) : existing.y,
      w: patch.w !== undefined ? Math.max(5, Number(patch.w)) : existing.w,
      h: patch.h !== undefined ? Math.max(5, Number(patch.h)) : existing.h,
      clip_polygon: patch.clipPolygon !== undefined ? patch.clipPolygon : existing.clip_polygon,
      edge_curves: patch.edgeCurves !== undefined ? patch.edgeCurves : existing.edge_curves,
      edge_modes: patch.edgeModes !== undefined ? patch.edgeModes : existing.edge_modes,
      corner_radii: patch.cornerRadii !== undefined ? patch.cornerRadii : existing.corner_radii,
      border_width:
        patch.borderWidth !== undefined ? Number(patch.borderWidth) : existing.border_width,
      border_radius:
        patch.borderRadius !== undefined ? Number(patch.borderRadius) : existing.border_radius,
      script_text: patch.scriptText !== undefined ? String(patch.scriptText) : existing.script_text,
      image_prompt:
        patch.imagePrompt !== undefined ? String(patch.imagePrompt) : existing.image_prompt,
      negative_prompt:
        patch.negativePrompt !== undefined
          ? String(patch.negativePrompt)
          : existing.negative_prompt,
      media_id: patch.mediaId !== undefined ? patch.mediaId : existing.media_id,
      media_anchor: nextAnchor,
      image_fit: patch.imageFit !== undefined ? patch.imageFit : existing.image_fit,
      image_zoom: patch.imageZoom !== undefined ? Number(patch.imageZoom) : existing.image_zoom,
      image_offset_x: nextOffsetX,
      image_offset_y: nextOffsetY,
      // Compositing layers: full-list replacement, validated + clamped.
      image_layers:
        patch.imageLayers !== undefined
          ? formatPanelLayers(patch.imageLayers)
          : existing.image_layers || '[]',
      seed: patch.seed !== undefined ? patch.seed : existing.seed,
    };

    db.prepare(
      `UPDATE panels SET
        sort_order = ?, x = ?, y = ?, w = ?, h = ?, clip_polygon = ?, edge_curves = ?, edge_modes = ?, corner_radii = ?,
        border_width = ?, border_radius = ?,
        script_text = ?, image_prompt = ?, negative_prompt = ?, media_id = ?, media_anchor = ?,
        image_fit = ?, image_zoom = ?, image_offset_x = ?, image_offset_y = ?, image_layers = ?, seed = ?
      WHERE id = ?`
    ).run(
      fields.sort_order,
      fields.x,
      fields.y,
      fields.w,
      fields.h,
      fields.clip_polygon,
      fields.edge_curves,
      fields.edge_modes,
      fields.corner_radii,
      fields.border_width,
      fields.border_radius,
      fields.script_text,
      fields.image_prompt,
      fields.negative_prompt,
      fields.media_id,
      fields.media_anchor,
      fields.image_fit,
      fields.image_zoom,
      fields.image_offset_x,
      fields.image_offset_y,
      fields.image_layers,
      fields.seed,
      panelId
    );

    touchProjectByPage(existing.page_id);
    return mapPanelRow(
      db
        .prepare(
          `SELECT pn.*, m.relative_path AS media_path, m.title AS media_title
           FROM panels pn LEFT JOIN media_assets m ON pn.media_id = m.id
           WHERE pn.id = ?`
        )
        .get(panelId)
    );
  }

  function batchUpdatePanels(updates = []) {
    if (!Array.isArray(updates) || updates.length === 0) return [];
    const results = [];
    db.exec('BEGIN');
    try {
      for (const item of updates) {
        if (item?.id && item?.patch) {
          results.push(updatePanel(item.id, item.patch));
        }
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    return results;
  }

  function splitPanel(panelId, mode = 'vertical') {
    const existing = db.prepare('SELECT * FROM panels WHERE id = ?').get(panelId);
    if (!existing) throw new Error('Case introuvable.');

    const pageRow = db
      .prepare('SELECT gutter, page_width FROM pages WHERE id = ?')
      .get(existing.page_id);
    const gap = fixedGapPctForPage(pageRow);
    if (mode === 'diagonal') {
      updatePanel(panelId, {
        clipPolygon: '0 0, 100 0, 0 92',
        edgeCurves: null,
        edgeModes: null,
        cornerRadii: null,
      });
      const second = createPanel(existing.page_id, {
        x: existing.x,
        y: existing.y,
        w: existing.w,
        h: existing.h,
        clipPolygon: '100 8, 100 100, 0 100',
        edgeCurves: null,
        borderWidth: existing.border_width,
        borderRadius: existing.border_radius,
      });
      return second;
    }

    if (mode === 'horizontal') {
      const halfH = Math.max(8, Math.round(((existing.h - gap) / 2) * 10) / 10);
      updatePanel(panelId, { h: halfH, clipPolygon: null, edgeCurves: null, edgeModes: null, cornerRadii: null });
      return createPanel(existing.page_id, {
        x: existing.x,
        y: Math.round((existing.y + halfH + gap) * 10) / 10,
        w: existing.w,
        h: Math.max(8, Math.round((existing.h - halfH - gap) * 10) / 10),
        borderWidth: existing.border_width,
        borderRadius: existing.border_radius,
      });
    }

    const halfW = Math.max(8, Math.round(((existing.w - gap) / 2) * 10) / 10);
    updatePanel(panelId, { w: halfW, clipPolygon: null, edgeCurves: null, edgeModes: null, cornerRadii: null });
    return createPanel(existing.page_id, {
      x: Math.round((existing.x + halfW + gap) * 10) / 10,
      y: existing.y,
      w: Math.max(8, Math.round((existing.w - halfW - gap) * 10) / 10),
      h: existing.h,
      borderWidth: existing.border_width,
      borderRadius: existing.border_radius,
    });
  }

  function deletePanel(panelId) {
    const existing = db.prepare('SELECT * FROM panels WHERE id = ?').get(panelId);
    if (!existing) return { deleted: false };
    touchProjectByPage(existing.page_id);
    db.prepare('DELETE FROM panels WHERE id = ?').run(panelId);
    return { deleted: true };
  }

  function createBubble(pageId, bubbleData = {}) {
    const maxRow = db
      .prepare('SELECT COALESCE(MAX(sort_order), 0) AS max_order FROM bubbles WHERE page_id = ?')
      .get(pageId);
    const sortOrder = bubbleData.sortOrder ?? (maxRow?.max_order || 0) + 1;
    const id = newId('bbl');
    const x = Number(bubbleData.x ?? 18);
    const y = Number(bubbleData.y ?? 16);
    const w = Number(bubbleData.w ?? 26);
    const h = Number(bubbleData.h ?? 13);

    db.prepare(
      `INSERT INTO bubbles (
        id, page_id, panel_id, type, speaker, text, x, y, w, h, tail_x, tail_y, font_size, align, sort_order, position_locked, tail_style
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      pageId,
      bubbleData.panelId ?? null,
      bubbleData.type || 'speech',
      String(bubbleData.speaker ?? ''),
      String(bubbleData.text ?? 'Nouveau dialogue…'),
      x,
      y,
      w,
      h,
      Number(bubbleData.tailX ?? x + w * 0.55),
      Number(bubbleData.tailY ?? y + h + 5),
      Number(bubbleData.fontSize ?? 15),
      bubbleData.align || 'center',
      sortOrder,
      bubbleData.positionLocked ? 1 : 0,
      bubbleData.tailStyle === 'curved' ? 'curved' : 'straight'
    );

    touchProjectByPage(pageId);
    return mapBubbleRow(db.prepare('SELECT * FROM bubbles WHERE id = ?').get(id));
  }

  function updateBubble(bubbleId, patch = {}) {
    const existing = db.prepare('SELECT * FROM bubbles WHERE id = ?').get(bubbleId);
    if (!existing) throw new Error('Bulle introuvable.');

    const fields = {
      panel_id: patch.panelId !== undefined ? patch.panelId : existing.panel_id,
      type: patch.type !== undefined ? patch.type : existing.type,
      speaker: patch.speaker !== undefined ? String(patch.speaker) : existing.speaker,
      text: patch.text !== undefined ? String(patch.text) : existing.text,
      x: patch.x !== undefined ? Number(patch.x) : existing.x,
      y: patch.y !== undefined ? Number(patch.y) : existing.y,
      w: patch.w !== undefined ? Math.max(8, Number(patch.w)) : existing.w,
      h: patch.h !== undefined ? Math.max(5, Number(patch.h)) : existing.h,
      tail_x: patch.tailX !== undefined ? Number(patch.tailX) : existing.tail_x,
      tail_y: patch.tailY !== undefined ? Number(patch.tailY) : existing.tail_y,
      font_size: patch.fontSize !== undefined ? Number(patch.fontSize) : existing.font_size,
      align: patch.align !== undefined ? patch.align : existing.align,
      position_locked:
        patch.positionLocked !== undefined
          ? patch.positionLocked
            ? 1
            : 0
          : existing.position_locked || 0,
      tail_style:
        patch.tailStyle !== undefined
          ? patch.tailStyle === 'curved'
            ? 'curved'
            : 'straight'
          : existing.tail_style || 'straight',
    };

    db.prepare(
      `UPDATE bubbles SET
        panel_id = ?, type = ?, speaker = ?, text = ?, x = ?, y = ?, w = ?, h = ?,
        tail_x = ?, tail_y = ?, font_size = ?, align = ?, position_locked = ?, tail_style = ?
      WHERE id = ?`
    ).run(
      fields.panel_id,
      fields.type,
      fields.speaker,
      fields.text,
      fields.x,
      fields.y,
      fields.w,
      fields.h,
      fields.tail_x,
      fields.tail_y,
      fields.font_size,
      fields.align,
      fields.position_locked,
      fields.tail_style,
      bubbleId
    );

    touchProjectByPage(existing.page_id);
    return mapBubbleRow(db.prepare('SELECT * FROM bubbles WHERE id = ?').get(bubbleId));
  }

  function deleteBubble(bubbleId) {
    const existing = db.prepare('SELECT * FROM bubbles WHERE id = ?').get(bubbleId);
    if (!existing) return { deleted: false };
    touchProjectByPage(existing.page_id);
    db.prepare('DELETE FROM bubbles WHERE id = ?').run(bubbleId);
    return { deleted: true };
  }

  function saveMediaAsset({
    projectId,
    pageNumber = 0,
    category = 'panel',
    title = '',
    prompt = '',
    width = 0,
    height = 0,
    buffer,
    mimeType = 'image/png',
    fileName = '',
  }) {
    const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
    if (!project) throw new Error('Projet introuvable.');
    if (!buffer || buffer.length === 0) throw new Error('Données image vides.');

    const cleanPage = Math.max(0, Number.parseInt(pageNumber, 10) || 0);
    const maxRow = db
      .prepare(
        'SELECT COALESCE(MAX(seq_number), 0) AS max_seq FROM media_assets WHERE project_id = ? AND page_number = ?'
      )
      .get(projectId, cleanPage);
    const seqNumber = (maxRow?.max_seq || 0) + 1;

    const ext = parseExtensionFromMimeOrName(mimeType, fileName);
    const relativePath = buildRelativeMediaPath(project.slug, cleanPage, seqNumber, ext);

    // Strip leading './' when resolving inside rootDir
    const absPath = path.join(baseRoot, relativePath.replace(/^\.\//, ''));
    // If custom imagesDir was supplied (e.g. unit tests), write inside resolvedImagesDir
    const targetPath =
      imagesDir && imagesDir !== path.join(baseRoot, 'images')
        ? path.join(resolvedImagesDir, project.slug, path.basename(relativePath))
        : absPath;

    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    fs.writeFileSync(targetPath, Buffer.from(buffer));

    const id = newId('med');
    const cleanTitle = String(title || '').trim() || path.basename(relativePath);
    db.prepare(
      `INSERT INTO media_assets (
        id, project_id, page_number, seq_number, relative_path, category, title, prompt, width, height, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      projectId,
      cleanPage,
      seqNumber,
      relativePath,
      category,
      cleanTitle,
      String(prompt || ''),
      Number(width) || 0,
      Number(height) || 0,
      nowIso()
    );

    db.prepare('UPDATE projects SET updated_at = ? WHERE id = ?').run(nowIso(), projectId);
    return mapMediaRow(db.prepare('SELECT * FROM media_assets WHERE id = ?').get(id));
  }

  function deleteMediaAsset(assetId) {
    const asset = db.prepare('SELECT * FROM media_assets WHERE id = ?').get(assetId);
    if (!asset) return { deleted: false };

    const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(asset.project_id);
    db.prepare('UPDATE panels SET media_id = NULL WHERE media_id = ?').run(assetId);
    db.prepare('UPDATE projects SET cover_media_id = NULL WHERE cover_media_id = ?').run(assetId);

    // Strip compositing layers referencing the deleted asset. Dangling layers
    // would render as broken images, so rewrite the JSON of affected panels.
    const panelsWithLayer = db
      .prepare('SELECT id, image_layers FROM panels WHERE image_layers LIKE ?')
      .all(`%${assetId}%`);
    for (const panelRow of panelsWithLayer) {
      const layers = parsePanelLayers(panelRow.image_layers);
      const nextLayers = removeLayerByMediaId(layers, assetId);
      if (nextLayers.length !== layers.length) {
        db.prepare('UPDATE panels SET image_layers = ? WHERE id = ?').run(
          formatPanelLayers(nextLayers),
          panelRow.id
        );
      }
    }

    db.prepare('DELETE FROM media_assets WHERE id = ?').run(assetId);

    const candidatePath =
      imagesDir && imagesDir !== path.join(baseRoot, 'images') && project
        ? path.join(resolvedImagesDir, project.slug, path.basename(asset.relative_path))
        : path.join(baseRoot, asset.relative_path.replace(/^\.\//, ''));

    if (fs.existsSync(candidatePath)) {
      fs.rmSync(candidatePath, { force: true });
    }
    return { deleted: true };
  }

  function getSettings() {
    const rows = db.prepare('SELECT key, value_json FROM app_settings').all();
    const out = structuredClone(DEFAULT_SETTINGS);
    for (const row of rows) {
      try {
        out[row.key] = { ...out[row.key], ...JSON.parse(row.value_json) };
      } catch {
        // Keep defaults on malformed JSON
      }
    }
    return out;
  }

  function saveSettings(nextSettings = {}) {
    const current = getSettings();
    const merged = {
      llm: { ...current.llm, ...(nextSettings.llm || {}) },
      comfyui: { ...current.comfyui, ...(nextSettings.comfyui || {}) },
    };
    const stmt = db.prepare(
      `INSERT INTO app_settings (key, value_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
    );
    const ts = nowIso();
    stmt.run('llm', JSON.stringify(merged.llm), ts);
    stmt.run('comfyui', JSON.stringify(merged.comfyui), ts);
    return merged;
  }

  function addChatMessage(
    projectId,
    { role = 'user', text = '', panelId = null, variations = [], contextMediaId = null } = {}
  ) {
    const id = newId('msg');
    const ts = nowIso();
    db.prepare(
      'INSERT INTO chat_messages (id, project_id, role, text, panel_id, variations_json, context_media_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(
      id,
      projectId,
      role,
      String(text),
      panelId,
      JSON.stringify(variations || []),
      contextMediaId,
      ts
    );
    return mapChatRow(db.prepare('SELECT * FROM chat_messages WHERE id = ?').get(id));
  }

  function clearChatMessages(projectId) {
    db.prepare('DELETE FROM chat_messages WHERE project_id = ?').run(projectId);
    return { cleared: true };
  }

  function getMediaAsset(assetId) {
    const row = db.prepare('SELECT * FROM media_assets WHERE id = ?').get(assetId);
    return row ? mapMediaRow(row) : null;
  }

  /**
   * Absolute path of a media file on disk, resolved exactly like
   * saveMediaAsset/deleteMediaAsset write and remove it (the stored
   * relative_path is './images/<slug>/<file>' from the app root).
   */
  function getMediaAssetPath(assetId) {
    const asset = getMediaAsset(assetId);
    if (!asset) return null;
    const customImagesDir = imagesDir && imagesDir !== path.join(baseRoot, 'images');
    if (customImagesDir) {
      const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(asset.projectId);
      if (project) {
        return path.join(resolvedImagesDir, project.slug, path.basename(asset.relativePath));
      }
    }
    return path.join(baseRoot, asset.relativePath.replace(/^\.\//, ''));
  }

  /**
   * Copies the workflows shipped with the application into the user's
   * workflows/ folder (missing files only). No-op in dev, where both point
   * to the same folder.
   */
  function syncBundledWorkflows() {
    if (!bundledWorkflowsDir) return;
    let bundled = [];
    try {
      bundled = fs
        .readdirSync(bundledWorkflowsDir)
        .filter((f) => f.toLowerCase().endsWith('.json'));
    } catch {
      return;
    }
    fs.mkdirSync(resolvedWorkflowsDir, { recursive: true });
    for (const fileName of bundled) {
      const source = path.join(bundledWorkflowsDir, fileName);
      const target = path.join(resolvedWorkflowsDir, fileName);
      try {
        if (!fs.existsSync(target) && path.resolve(source) !== path.resolve(target)) {
          fs.copyFileSync(source, target);
        }
      } catch {
        // A workflow that cannot be copied must not block startup.
      }
    }
  }

  /**
   * Startup repair of the persisted comfyui settings:
   * - drops the pre-workflows-library legacy `workflow` graph blob (nothing
   *   reads it anymore; generation now always resolves a workflows/ file);
   * - replaces a defaultWorkflowId that no longer matches any file in
   *   workflows/ (deleted or renamed workflow) with the same default the
   *   generator resolves at runtime — the first workflow without LoadImage
   *   slots, else the first available.
   */
  function healComfyDefaultWorkflow() {
    let current;
    try {
      current = getSettings();
    } catch {
      return;
    }
    const comfy = { ...(current?.comfyui || {}) };
    const wantedId = comfy.defaultWorkflowId;
    let changed = false;
    if ('workflow' in comfy) {
      delete comfy.workflow;
      changed = true;
    }
    if (wantedId && !getWorkflow(wantedId)) {
      const available = listWorkflows().filter((w) => !w.error);
      const pick = available.find((w) => w.loadImageCount === 0) || available[0];
      if (pick && pick.id !== wantedId) {
        comfy.defaultWorkflowId = pick.id;
        changed = true;
      }
    }
    if (!changed) return;
    try {
      // Écriture directe : saveSettings fusionne par spread et ne peut pas
      // supprimer la clé legacy `workflow` du réglage persisté.
      db.prepare(
        `INSERT INTO app_settings (key, value_json, updated_at)
         VALUES ('comfyui', ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
      ).run(JSON.stringify(comfy), nowIso());
    } catch {
      // A failed heal must not block startup; the runtime fallback in
      // ai-connectors resolves the workflow per generation anyway.
    }
  }

  // ---- Bibliothèque de workflows ComfyUI (dossier workflows/, partagée) ----

  function sanitizeWorkflowId(id) {
    const clean = String(id || '')
      .trim()
      .replace(/\.json$/i, '')
      .replace(/[^a-zA-Z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '');
    return clean || null;
  }

  function workflowFilePath(id) {
    const clean = sanitizeWorkflowId(id);
    if (!clean) throw new Error('Identifiant de workflow invalide.');
    return path.join(resolvedWorkflowsDir, `${clean}.json`);
  }

  function readWorkflowFile(fileName) {
    const raw = fs.readFileSync(path.join(resolvedWorkflowsDir, fileName), 'utf8');
    let json;
    try {
      json = JSON.parse(raw);
    } catch {
      throw new Error(`JSON invalide dans workflows/${fileName}.`);
    }
    const fallbackName = fileName.replace(/\.json$/i, '');
    const doc = parseWorkflowDocument(json, fallbackName);
    const detected = detectWorkflowMapping(doc.workflow);
    return {
      id: fallbackName,
      name: doc.name,
      description: doc.description,
      workflow: doc.workflow,
      mapping: doc.mapping,
      detectedMapping: detected,
      nodeCount: Object.keys(doc.workflow).length,
      updatedAt: fs.statSync(path.join(resolvedWorkflowsDir, fileName)).mtime.toISOString(),
    };
  }

  function listWorkflows() {
    fs.mkdirSync(resolvedWorkflowsDir, { recursive: true });
    const out = [];
    for (const fileName of fs.readdirSync(resolvedWorkflowsDir)) {
      if (!fileName.toLowerCase().endsWith('.json')) continue;
      try {
        const wf = readWorkflowFile(fileName);
        out.push({
          id: wf.id,
          name: wf.name,
          description: wf.description,
          nodeCount: wf.nodeCount,
          hasLoadImage: Boolean(wf.detectedMapping.loadImage),
          loadImageCount: Array.isArray(wf.detectedMapping.loadImages)
            ? wf.detectedMapping.loadImages.length
            : wf.detectedMapping.loadImage
            ? 1
            : 0,
          updatedAt: wf.updatedAt,
        });
      } catch (err) {
        out.push({ id: fileName.replace(/\.json$/i, ''), error: err.message });
      }
    }
    out.sort((a, b) => String(a.id).localeCompare(String(b.id)));
    return out;
  }

  function getWorkflow(id) {
    fs.mkdirSync(resolvedWorkflowsDir, { recursive: true });
    try {
      return readWorkflowFile(`${sanitizeWorkflowId(id)}.json`);
    } catch {
      return null;
    }
  }

  function saveWorkflow(id, { name, description, workflow, mapping } = {}) {
    if (!workflow || typeof workflow !== 'object') {
      throw new Error('Le workflow (graphe API ComfyUI) est requis.');
    }
    fs.mkdirSync(resolvedWorkflowsDir, { recursive: true });
    const doc = buildWorkflowDocument({ name, description, workflow, mapping });
    const file = workflowFilePath(id);
    fs.writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`, 'utf8');
    return getWorkflow(path.basename(file, '.json'));
  }

  function deleteWorkflow(id) {
    const file = workflowFilePath(id);
    if (!fs.existsSync(file)) return { deleted: false };
    fs.rmSync(file, { force: true });
    return { deleted: true };
  }

  syncBundledWorkflows();
  healComfyDefaultWorkflow();

  return {
    baseRoot,
    dbPath,
    imagesDir: resolvedImagesDir,
    workflowsDir: resolvedWorkflowsDir,
    listProjects,
    getProjectWorkspace,
    createProject,
    updateProject,
    deleteProject,
    createChapter,
    updateChapter,
    deleteChapter,
    createPage,
    updatePage,
    deletePage,
    restorePageSnapshot,
    applyTemplateToPage,
    createPanel,
    updatePanel,
    batchUpdatePanels,
    splitPanel,
    deletePanel,
    createBubble,
    updateBubble,
    deleteBubble,
    saveMediaAsset,
    getMediaAsset,
    getMediaAssetPath,
    deleteMediaAsset,
    listWorkflows,
    getWorkflow,
    saveWorkflow,
    deleteWorkflow,
    addChatMessage,
    clearChatMessages,
    getSettings,
    saveSettings,
    close: () => db.close(),
  };
}

function initSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      slug TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      format TEXT NOT NULL DEFAULT 'bd',
      reading_direction TEXT NOT NULL DEFAULT 'ltr',
      page_width INTEGER NOT NULL DEFAULT 1654,
      page_height INTEGER NOT NULL DEFAULT 2339,
      margin INTEGER NOT NULL DEFAULT 48,
      gutter INTEGER NOT NULL DEFAULT 24,
      grayscale INTEGER NOT NULL DEFAULT 0,
      screentone INTEGER NOT NULL DEFAULT 0,
      synopsis TEXT NOT NULL DEFAULT '',
      cover_media_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS chapters (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 1,
      synopsis TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS pages (
      id TEXT PRIMARY KEY,
      chapter_id TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
      page_number INTEGER NOT NULL DEFAULT 1,
      title TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      page_width INTEGER NOT NULL DEFAULT 1654,
      page_height INTEGER NOT NULL DEFAULT 2339,
      margin INTEGER NOT NULL DEFAULT 48,
      gutter INTEGER NOT NULL DEFAULT 24,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS media_assets (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      page_number INTEGER NOT NULL DEFAULT 0,
      seq_number INTEGER NOT NULL DEFAULT 1,
      relative_path TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'panel',
      title TEXT NOT NULL DEFAULT '',
      prompt TEXT NOT NULL DEFAULT '',
      width INTEGER NOT NULL DEFAULT 0,
      height INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS panels (
      id TEXT PRIMARY KEY,
      page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
      sort_order INTEGER NOT NULL DEFAULT 1,
      x REAL NOT NULL,
      y REAL NOT NULL,
      w REAL NOT NULL,
      h REAL NOT NULL,
      clip_polygon TEXT,
      edge_curves TEXT,
      edge_modes TEXT,
      corner_radii TEXT,
      border_width REAL NOT NULL DEFAULT 2.5,
      border_radius REAL NOT NULL DEFAULT 2,
      script_text TEXT NOT NULL DEFAULT '',
      image_prompt TEXT NOT NULL DEFAULT '',
      negative_prompt TEXT NOT NULL DEFAULT '',
      media_id TEXT REFERENCES media_assets(id) ON DELETE SET NULL,
      media_anchor TEXT NOT NULL DEFAULT 'free',
      image_fit TEXT NOT NULL DEFAULT 'cover',
      image_zoom REAL NOT NULL DEFAULT 1,
      image_offset_x REAL NOT NULL DEFAULT 0,
      image_offset_y REAL NOT NULL DEFAULT 0,
      image_layers TEXT NOT NULL DEFAULT '[]',
      seed INTEGER
    );

    CREATE TABLE IF NOT EXISTS bubbles (
      id TEXT PRIMARY KEY,
      page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
      panel_id TEXT REFERENCES panels(id) ON DELETE SET NULL,
      type TEXT NOT NULL DEFAULT 'speech',
      speaker TEXT NOT NULL DEFAULT '',
      text TEXT NOT NULL DEFAULT '',
      x REAL NOT NULL,
      y REAL NOT NULL,
      w REAL NOT NULL,
      h REAL NOT NULL,
      tail_x REAL NOT NULL,
      tail_y REAL NOT NULL,
      font_size INTEGER NOT NULL DEFAULT 15,
      align TEXT NOT NULL DEFAULT 'center',
      sort_order INTEGER NOT NULL DEFAULT 1,
      position_locked INTEGER NOT NULL DEFAULT 0,
      tail_style TEXT NOT NULL DEFAULT 'straight'
    );

    CREATE TABLE IF NOT EXISTS chat_messages (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      role TEXT NOT NULL DEFAULT 'user',
      text TEXT NOT NULL DEFAULT '',
      panel_id TEXT,
      variations_json TEXT NOT NULL DEFAULT '[]',
      context_media_id TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);

  for (const sql of [
    'ALTER TABLE panels ADD COLUMN clip_polygon TEXT',
    'ALTER TABLE panels ADD COLUMN edge_curves TEXT',
    'ALTER TABLE panels ADD COLUMN edge_modes TEXT',
    'ALTER TABLE panels ADD COLUMN corner_radii TEXT',
    "ALTER TABLE panels ADD COLUMN media_anchor TEXT NOT NULL DEFAULT 'free'",
    'ALTER TABLE panels ADD COLUMN image_layers TEXT NOT NULL DEFAULT \'[]\'',
    'ALTER TABLE bubbles ADD COLUMN position_locked INTEGER NOT NULL DEFAULT 0',
    "ALTER TABLE bubbles ADD COLUMN tail_style TEXT NOT NULL DEFAULT 'straight'",
    'ALTER TABLE chat_messages ADD COLUMN context_media_id TEXT',
  ]) {
    try {
      db.exec(sql);
    } catch {
      // Column already present
    }
  }
}

function seedDefaultsIfNeeded(db, { imagesDir, seedDir }) {
  const count = db.prepare('SELECT COUNT(*) AS count FROM projects').get().count;
  const settingsCount = db.prepare('SELECT COUNT(*) AS count FROM app_settings').get().count;
  const ts = new Date().toISOString();

  if (settingsCount === 0) {
    const stmt = db.prepare(
      'INSERT INTO app_settings (key, value_json, updated_at) VALUES (?, ?, ?)'
    );
    stmt.run('llm', JSON.stringify(DEFAULT_SETTINGS.llm), ts);
    stmt.run('comfyui', JSON.stringify(DEFAULT_SETTINGS.comfyui), ts);
  }

  if (count > 0) return;

  const copySeedImage = (seedFilename, slug, pageNum, seqNum) => {
    const src = path.join(seedDir, seedFilename);
    if (!fs.existsSync(src)) return null;
    const relPath = buildRelativeMediaPath(slug, pageNum, seqNum, 'jpg');
    const dest = path.join(imagesDir, slug, path.basename(relPath));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
    return relPath;
  };

  // Seed Project 1: Franco-Belgian BD
  const bdId = 'prj_veilleurs_01';
  const bdSlug = 'les-veilleurs-d-ardoise';
  db.prepare(
    `INSERT INTO projects (
      id, slug, title, format, reading_direction, page_width, page_height,
      margin, gutter, grayscale, screentone, synopsis, created_at, updated_at
    ) VALUES (?, ?, ?, 'bd', 'ltr', 1654, 2339, 48, 24, 0, 0, ?, ?, ?)`
  ).run(
    bdId,
    bdSlug,
    "Les Veilleurs d'Ardoise",
    "Sur la côte bretonne, une cartographe découvre qu'un phare désaffecté projette la carte d'îles englouties à chaque grande marée.",
    ts,
    ts
  );

  const bdCh1 = 'chp_veilleurs_01';
  db.prepare(
    'INSERT INTO chapters (id, project_id, title, sort_order, synopsis, created_at) VALUES (?, ?, ?, 1, ?, ?)'
  ).run(bdCh1, bdId, 'Chapitre 1 : La Marée de Plomb', 'Ouverture au port de Ker-Vran et découverte de l’astrolabe.', ts);

  const bdPg1 = 'pag_veilleurs_01';
  db.prepare(
    'INSERT INTO pages (id, chapter_id, page_number, title, notes, page_width, page_height, margin, gutter, created_at) VALUES (?, ?, 1, ?, ?, 1654, 2339, 48, 24, ?)'
  ).run(bdPg1, bdCh1, 'Planche 1 — Le Phare sous la brume', 'Ambiance ligne claire, rythme calme puis tension sur les toits.', ts);

  const m1 = copySeedImage('bd_harbor_mist.jpg', bdSlug, 1, 1);
  const m2 = copySeedImage('bd_workshop_desk.jpg', bdSlug, 1, 2);
  const m3 = copySeedImage('bd_rooftop_chase.jpg', bdSlug, 1, 3);

  const insertAsset = db.prepare(
    `INSERT INTO media_assets (
      id, project_id, page_number, seq_number, relative_path, category, title, prompt, width, height, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  if (m1) {
    insertAsset.run(
      'med_bd_01',
      bdId,
      1,
      1,
      m1,
      'background',
      'Port de Ker-Vran',
      'Franco-Belgian ligne claire comic panel of a misty Breton harbor lighthouse at dawn',
      1152,
      896,
      ts
    );
    db.prepare('UPDATE projects SET cover_media_id = ? WHERE id = ?').run('med_bd_01', bdId);
  }
  if (m2) {
    insertAsset.run(
      'med_bd_02',
      bdId,
      1,
      2,
      m2,
      'character',
      'Solène (Cartographe)',
      'Female cartographer examining brass astrolabes and maps at wooden drafting desk',
      1152,
      896,
      ts
    );
  }
  if (m3) {
    insertAsset.run(
      'med_bd_03',
      bdId,
      1,
      3,
      m3,
      'style',
      'Course sur les ardoises',
      'Courier in long coat crossing wet slate rooftops overlooking coastal town at twilight',
      1344,
      768,
      ts
    );
  }

  const insertPanel = db.prepare(
    `INSERT INTO panels (
      id, page_id, sort_order, x, y, w, h, border_width, border_radius,
      script_text, image_prompt, negative_prompt, media_id, image_fit, image_zoom, image_offset_x, image_offset_y
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 2.5, 2, ?, ?, '', ?, 'cover', 1, 0, 0)`
  );

  insertPanel.run(
    'pnl_bd_01',
    bdPg1,
    1,
    0,
    0,
    48.8,
    46,
    "Plan d'ensemble sur le petit port breton noyé dans la brume matinale. La lanterne du phare luit encore faiblement.",
    'Franco-Belgian ligne claire comic panel of misty Breton stone harbor and lighthouse at dawn, crisp ink outlines',
    m1 ? 'med_bd_01' : null
  );

  insertPanel.run(
    'pnl_bd_02',
    bdPg1,
    2,
    51.2,
    0,
    48.8,
    46,
    "Intérieur de l'atelier. Solène calibre un astrolabe de laiton sur une carte marine annotée à la main.",
    'Franco-Belgian comic illustration of female cartographer calibrating brass astrolabe over antique map, sunlit oak desk',
    m2 ? 'med_bd_02' : null
  );

  insertPanel.run(
    'pnl_bd_03',
    bdPg1,
    3,
    0,
    48.4,
    100,
    51.6,
    "Crépuscule. Un messager en long manteau file sur les toits d'ardoise mouillés au-dessus du port.",
    'Wide cinematic Franco-Belgian comic panel of courier crossing wet slate rooftops above coastal harbor at dusk',
    m3 ? 'med_bd_03' : null
  );

  const insertBubble = db.prepare(
    `INSERT INTO bubbles (
      id, page_id, panel_id, type, speaker, text, x, y, w, h, tail_x, tail_y, font_size, align, sort_order
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'center', ?)`
  );

  insertBubble.run(
    'bbl_bd_01',
    bdPg1,
    'pnl_bd_01',
    'caption',
    'Narrateur',
    'Ker-Vran, 6h12. La brume n’avait pas quitté le môle depuis trois jours.',
    3,
    3,
    34,
    9,
    3,
    3,
    15,
    1
  );

  insertBubble.run(
    'bbl_bd_02',
    bdPg1,
    'pnl_bd_02',
    'speech',
    'Solène',
    'Trois degrés de dérive… Le relevé du phare ne correspond à aucune carte officielle.',
    53,
    3,
    36,
    14,
    72,
    21,
    13,
    2
  );

  insertBubble.run(
    'bbl_bd_03',
    bdPg1,
    'pnl_bd_03',
    'speech',
    'Le Messager',
    'Il faut prévenir Solène avant la basse mer !',
    58,
    53,
    28,
    10,
    46,
    66,
    16,
    3
  );

  // Seed initial Co-Creation chat context for BD project
  const insertChat = db.prepare(
    'INSERT INTO chat_messages (id, project_id, role, text, panel_id, variations_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
  );
  insertChat.run(
    'msg_bd_01',
    bdId,
    'user',
    'Génère la case 3 avec une vue panoramique sur les toits d’ardoise au crépuscule…',
    'pnl_bd_03',
    '[]',
    ts
  );
  insertChat.run(
    'msg_bd_02',
    bdId,
    'assistant',
    'Voici la proposition retenue au ratio panoramique de la case 3. Cliquez sur une vignette ou décrivez une nouvelle idée ci-dessous.',
    'pnl_bd_03',
    JSON.stringify(
      [m3, m1, m2]
        .filter(Boolean)
        .map((rel, idx) => ({
          mediaId: idx === 0 ? 'med_bd_03' : idx === 1 ? 'med_bd_01' : 'med_bd_02',
          relativePath: rel,
          label: idx === 0 ? 'Toits au crépuscule' : idx === 1 ? 'Port dans la brume' : 'Atelier de Solène',
        }))
    ),
    ts
  );

  // Page 2 ready for editing
  const bdPg2 = 'pag_veilleurs_02';
  db.prepare(
    'INSERT INTO pages (id, chapter_id, page_number, title, notes, page_width, page_height, margin, gutter, created_at) VALUES (?, ?, 2, ?, ?, 1654, 2339, 48, 24, ?)'
  ).run(bdPg2, bdCh1, 'Planche 2 — La Porte de Granit', 'Séquence d’arrivée à l’atelier (prête à illustrer).', ts);

  const pg2Rects = buildGridPanels('grid_2x2', 'ltr', 2.4);
  const pg2Scripts = [
    "Coups rapides frappés contre le volet de bois de l'atelier.",
    'Solène ouvre la porte, lanterne à la main.',
    'Le messager tend un cylindre de cuir scellé à la cire.',
    'Gros plan sur la carte dépliée montrant un récif inconnu.',
  ];
  pg2Rects.forEach((rect, idx) => {
    insertPanel.run(
      `pnl_bd2_${idx + 1}`,
      bdPg2,
      rect.sortOrder,
      rect.x,
      rect.y,
      rect.w,
      rect.h,
      pg2Scripts[idx],
      '',
      null
    );
  });

  // Seed Project 2: Manga RTL B&W
  const mgId = 'prj_lame_01';
  const mgSlug = 'lame-de-pluie';
  db.prepare(
    `INSERT INTO projects (
      id, slug, title, format, reading_direction, page_width, page_height,
      margin, gutter, grayscale, screentone, synopsis, created_at, updated_at
    ) VALUES (?, ?, ?, 'manga', 'rtl', 1440, 2048, 56, 24, 1, 1, ?, ?, ?)`
  ).run(
    mgId,
    mgSlug,
    'Lame de Pluie',
    "Récit manga en lecture droite-à-gauche : un ronin escorte un parchemin sous les pluies d'automne.",
    ts,
    ts
  );

  const mgCh1 = 'chp_lame_01';
  db.prepare(
    'INSERT INTO chapters (id, project_id, title, sort_order, synopsis, created_at) VALUES (?, ?, ?, 1, ?, ?)'
  ).run(mgCh1, mgId, 'Chapitre 1 : Le Pont des Cèdres', 'Rencontre silencieuse sous l’averse.', ts);

  const mgPg1 = 'pag_lame_01';
  db.prepare(
    'INSERT INTO pages (id, chapter_id, page_number, title, notes, page_width, page_height, margin, gutter, created_at) VALUES (?, ?, 1, ?, ?, 1440, 2048, 56, 24, ?)'
  ).run(mgPg1, mgCh1, 'Page 1 — Sous l’averse', 'Lecture droite à gauche, contraste encre noire et trames.', ts);

  const m4 = copySeedImage('manga_ink_duel.jpg', mgSlug, 1, 1);
  if (m4) {
    insertAsset.run(
      'med_mg_01',
      mgId,
      1,
      1,
      m4,
      'panel',
      'Pont sous la pluie',
      'Black and white Japanese manga illustration of wanderer on rainy wooden bridge with halftone screentones',
      896,
      1152,
      ts
    );
    db.prepare('UPDATE projects SET cover_media_id = ? WHERE id = ?').run('med_mg_01', mgId);
  }

  insertPanel.run(
    'pnl_mg_01',
    mgPg1,
    1,
    42,
    0,
    58,
    62,
    'Case 1 (droite) : Le voyageur s’immobilise au milieu du pont de bois sous la pluie battante.',
    'Traditional Japanese manga ink panel of lone swordsman standing on rainy wooden bridge among mist and pines, screentones',
    m4 ? 'med_mg_01' : null
  );
  insertPanel.run(
    'pnl_mg_02',
    mgPg1,
    2,
    0,
    0,
    39.5,
    30,
    'Case 2 (haut gauche) : Gouttes d’eau glissant le long du fourreau laqué.',
    'Close-up black and white manga panel of raindrops falling along black lacquered katana scabbard, high contrast ink',
    null
  );
  insertPanel.run(
    'pnl_mg_03',
    mgPg1,
    3,
    0,
    32.2,
    39.5,
    29.8,
    'Case 3 (milieu gauche) : Silhouette immobile entre les cèdres dans la brume.',
    'Black and white manga panel of mysterious silhouette standing between misty pine trees, dramatic screentones',
    null
  );
  insertPanel.run(
    'pnl_mg_04',
    mgPg1,
    4,
    0,
    64.2,
    100,
    35.8,
    'Case 4 (large bas) : L’écho de l’acier résonne au-dessus du torrent.',
    'Wide dramatic black and white manga panel of mountain river rushing below wooden bridge, rain speedlines',
    null
  );

  insertBubble.run(
    'bbl_mg_01',
    mgPg1,
    'pnl_mg_01',
    'speech',
    'Kuro',
    'Inutile de vous cacher dans les cèdres… je vous ai entendu avant la pluie.',
    46,
    5,
    28,
    12,
    65,
    22,
    15,
    1
  );
}

function mapProjectRow(row) {
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    format: row.format,
    readingDirection: row.reading_direction,
    pageWidth: row.page_width,
    pageHeight: row.page_height,
    margin: row.margin,
    gutter: row.gutter,
    grayscale: Boolean(row.grayscale),
    screentone: Boolean(row.screentone),
    synopsis: row.synopsis,
    coverMediaId: row.cover_media_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapChapterRow(row) {
  return {
    id: row.id,
    projectId: row.project_id,
    title: row.title,
    sortOrder: row.sort_order,
    synopsis: row.synopsis,
    createdAt: row.created_at,
  };
}

function mapPageRow(row) {
  return {
    id: row.id,
    chapterId: row.chapter_id,
    pageNumber: row.page_number,
    title: row.title,
    notes: row.notes,
    pageWidth: row.page_width,
    pageHeight: row.page_height,
    margin: row.margin,
    gutter: row.gutter,
    createdAt: row.created_at,
  };
}

function mapPanelRow(row) {
  return {
    id: row.id,
    pageId: row.page_id,
    sortOrder: row.sort_order,
    x: row.x,
    y: row.y,
    w: row.w,
    h: row.h,
    clipPolygon: row.clip_polygon || null,
    edgeCurves: row.edge_curves || null,
    edgeModes: row.edge_modes || null,
    cornerRadii: row.corner_radii || null,
    borderWidth: row.border_width,
    borderRadius: row.border_radius,
    scriptText: row.script_text,
    imagePrompt: row.image_prompt,
    negativePrompt: row.negative_prompt,
    mediaId: row.media_id,
    mediaPath: row.media_path || null,
    mediaTitle: row.media_title || null,
    mediaAnchor: row.media_anchor || 'free',
    imageFit: row.image_fit,
    imageZoom: row.image_zoom,
    imageOffsetX: row.image_offset_x,
    imageOffsetY: row.image_offset_y,
    imageLayers: parsePanelLayers(row.image_layers),
    seed: row.seed,
  };
}

function mapBubbleRow(row) {
  return {
    id: row.id,
    pageId: row.page_id,
    panelId: row.panel_id,
    type: row.type,
    speaker: row.speaker,
    text: row.text,
    x: row.x,
    y: row.y,
    w: row.w,
    h: row.h,
    tailX: row.tail_x,
    tailY: row.tail_y,
    fontSize: row.font_size,
    align: row.align,
    sortOrder: row.sort_order,
    positionLocked: Boolean(row.position_locked),
    tailStyle: row.tail_style === 'curved' ? 'curved' : 'straight',
  };
}

function mapMediaRow(row) {
  return {
    id: row.id,
    projectId: row.project_id,
    pageNumber: row.page_number,
    seqNumber: row.seq_number,
    relativePath: row.relative_path,
    category: row.category,
    title: row.title,
    prompt: row.prompt,
    width: row.width,
    height: row.height,
    createdAt: row.created_at,
  };
}

function mapChatRow(row) {
  let variations = [];
  try {
    variations = JSON.parse(row.variations_json || '[]');
  } catch {
    variations = [];
  }
  return {
    id: row.id,
    projectId: row.project_id,
    role: row.role,
    text: row.text,
    panelId: row.panel_id || null,
    contextMediaId: row.context_media_id || null,
    variations,
    createdAt: row.created_at,
  };
}
