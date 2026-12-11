export const FORMAT_PRESETS = {
  bd: {
    id: 'bd',
    label: 'Bande dessinée',
    shortLabel: 'BD franco-belge',
    readingDirection: 'ltr',
    pageWidth: 1654,
    pageHeight: 2339,
    margin: 48,
    gutter: 24,
    grayscale: false,
    screentone: false,
    description: 'Planche verticale classique (format A4 / 24x32), lecture gauche à droite.',
  },
  comics: {
    id: 'comics',
    label: 'Comics US',
    shortLabel: 'Comics',
    readingDirection: 'ltr',
    pageWidth: 1600,
    pageHeight: 2475,
    margin: 44,
    gutter: 22,
    grayscale: false,
    screentone: false,
    description: 'Page américaine élancée, cadrage dynamique et gouttières franches.',
  },
  manga: {
    id: 'manga',
    label: 'Manga',
    shortLabel: 'Manga RTL',
    readingDirection: 'rtl',
    pageWidth: 1440,
    pageHeight: 2048,
    margin: 56,
    gutter: 24,
    grayscale: true,
    screentone: true,
    description: 'Lecture droite à gauche, rendu noir et blanc et trames optionnelles.',
  },
  webtoon: {
    id: 'webtoon',
    label: 'Webtoon',
    shortLabel: 'Webtoon',
    readingDirection: 'ttb',
    pageWidth: 800,
    pageHeight: 2800,
    margin: 28,
    gutter: 56,
    grayscale: false,
    screentone: false,
    description: 'Épisode vertical défilant sans pagination, enchaînement fluide des cases.',
  },
};

export function getFormatPreset(formatId) {
  return FORMAT_PRESETS[formatId] || FORMAT_PRESETS.bd;
}

/**
 * Computes normalized panel rectangles (0..100%) inside the printable page frame.
 * Respects readingDirection ('ltr', 'rtl', or 'ttb') when assigning reading order.
 */
export function buildGridPanels(templateId, readingDirection = 'ltr', gutterPct = 2.4) {
  const g = Math.max(0.5, Math.min(8, Number(gutterPct) || 2.4));

  const templates = {
    grid_2x2: () => {
      const w = (100 - g) / 2;
      const h = (100 - g) / 2;
      const raw = [
        { x: 0, y: 0, w, h },
        { x: w + g, y: 0, w, h },
        { x: 0, y: h + g, w, h },
        { x: w + g, y: h + g, w, h },
      ];
      return sortPanelsByReadingOrder(raw, readingDirection);
    },
    grid_3x2: () => {
      const w = (100 - g) / 2;
      const h = (100 - 2 * g) / 3;
      const raw = [
        { x: 0, y: 0, w, h },
        { x: w + g, y: 0, w, h },
        { x: 0, y: h + g, w, h },
        { x: w + g, y: h + g, w, h },
        { x: 0, y: 2 * (h + g), w, h },
        { x: w + g, y: 2 * (h + g), w, h },
      ];
      return sortPanelsByReadingOrder(raw, readingDirection);
    },
    hero_top: () => {
      const topH = 44;
      const botH = 100 - topH - g;
      const halfW = (100 - g) / 2;
      const raw = [
        { x: 0, y: 0, w: 100, h: topH },
        { x: 0, y: topH + g, w: halfW, h: botH },
        { x: halfW + g, y: topH + g, w: halfW, h: botH },
      ];
      return sortPanelsByReadingOrder(raw, readingDirection);
    },
    strips_3: () => {
      const h = (100 - 2 * g) / 3;
      const raw = [
        { x: 0, y: 0, w: 100, h },
        { x: 0, y: h + g, w: 100, h },
        { x: 0, y: 2 * (h + g), w: 100, h },
      ];
      return sortPanelsByReadingOrder(raw, readingDirection);
    },
    manga_dynamic: () => {
      const row1H = 30;
      const row2H = 36;
      const row3H = 100 - row1H - row2H - 2 * g;
      const w60 = (100 - g) * 0.6;
      const w40 = 100 - g - w60;
      const raw =
        readingDirection === 'rtl'
          ? [
              { x: w40 + g, y: 0, w: w60, h: row1H },
              { x: 0, y: 0, w: w40, h: row1H },
              { x: 0, y: row1H + g, w: 100, h: row2H },
              { x: w60 + g, y: row1H + row2H + 2 * g, w: w40, h: row3H },
              { x: 0, y: row1H + row2H + 2 * g, w: w60, h: row3H },
            ]
          : [
              { x: 0, y: 0, w: w60, h: row1H },
              { x: w60 + g, y: 0, w: w40, h: row1H },
              { x: 0, y: row1H + g, w: 100, h: row2H },
              { x: 0, y: row1H + row2H + 2 * g, w: w40, h: row3H },
              { x: w40 + g, y: row1H + row2H + 2 * g, w: w60, h: row3H },
            ];
      return sortPanelsByReadingOrder(raw, readingDirection);
    },
    webtoon_scroll: () => {
      const gap = Math.max(g, 3.5);
      const h = (100 - 3 * gap) / 4;
      const raw = [
        { x: 4, y: 0, w: 92, h },
        { x: 4, y: h + gap, w: 92, h },
        { x: 4, y: 2 * (h + gap), w: 92, h },
        { x: 4, y: 3 * (h + gap), w: 92, h },
      ];
      return sortPanelsByReadingOrder(raw, readingDirection);
    },
    comic_diag: () => {
      const row1H = 36;
      const row2H = 26;
      const row3H = 100 - row1H - row2H - 2 * g;
      const leftW = 58;
      const rightW = 100 - leftW - g;
      const halfW = (100 - g) / 2;
      const raw = [
        { x: 0, y: 0, w: leftW, h: row1H, clipPolygon: '0 0, 100 0, 0 92' },
        { x: 0, y: 0, w: leftW, h: row1H, clipPolygon: '100 8, 100 100, 0 100' },
        { x: leftW + g, y: 0, w: rightW, h: row1H },
        { x: 0, y: row1H + g, w: 100, h: row2H },
        { x: 0, y: row1H + row2H + 2 * g, w: halfW, h: row3H },
        { x: halfW + g, y: row1H + row2H + 2 * g, w: halfW, h: row3H },
      ];
      return raw;
    },
  };

  const factory = templates[templateId] || templates.grid_2x2;
  return factory().map((panel, index) => ({
    ...panel,
    x: roundCoord(panel.x),
    y: roundCoord(panel.y),
    w: roundCoord(panel.w),
    h: roundCoord(panel.h),
    clipPolygon: panel.clipPolygon || null,
    sortOrder: index + 1,
  }));
}

export function sortPanelsByReadingOrder(panels, readingDirection = 'ltr') {
  const copy = [...panels];
  const rowTolerance = 6;
  copy.sort((a, b) => {
    const aCenterY = a.y + a.h / 2;
    const bCenterY = b.y + b.h / 2;
    if (Math.abs(aCenterY - bCenterY) > rowTolerance) {
      return a.y - b.y;
    }
    if (readingDirection === 'rtl') {
      return b.x + b.w - (a.x + a.w);
    }
    return a.x - b.x;
  });
  return copy;
}

export function getLayoutTemplates(formatId) {
  const base = [
    { id: 'comic_diag', label: 'Planche dynamique (diagonale)', count: 6 },
    { id: 'grid_2x2', label: 'Grille 2×2', count: 4 },
    { id: 'grid_3x2', label: 'Gaufrier 3×2', count: 6 },
    { id: 'hero_top', label: 'Panoramique + 2', count: 3 },
    { id: 'strips_3', label: '3 bandes', count: 3 },
    { id: 'manga_dynamic', label: 'Dynamique asymétrique', count: 5 },
    { id: 'webtoon_scroll', label: 'Bandeau Webtoon', count: 4 },
  ];
  if (formatId === 'webtoon') {
    return [base[6], base[4], base[1], base[3]];
  }
  if (formatId === 'manga') {
    return [base[5], base[0], base[1], base[2], base[3], base[4]];
  }
  return base;
}

function roundCoord(value) {
  return Math.round(value * 100) / 100;
}
