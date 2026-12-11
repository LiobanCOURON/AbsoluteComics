const ALLOWED_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp']);

export function slugifyProjectName(title) {
  const normalized = String(title || 'projet')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return normalized || 'projet';
}

export function parseExtensionFromMimeOrName(mimeType = '', fileName = '') {
  const lowerMime = String(mimeType).toLowerCase();
  if (lowerMime.includes('png')) return 'png';
  if (lowerMime.includes('webp')) return 'webp';
  if (lowerMime.includes('jpeg') || lowerMime.includes('jpg')) return 'jpg';

  const extMatch = String(fileName).toLowerCase().match(/\.([a-z0-9]+)$/);
  if (extMatch && ALLOWED_EXTENSIONS.has(extMatch[1])) {
    return extMatch[1] === 'jpeg' ? 'jpg' : extMatch[1];
  }
  return 'png';
}

export function formatMediaFilename(pageNumber, seqNumber, ext = 'png') {
  const safePage = Math.max(0, Math.min(999, Number.parseInt(pageNumber, 10) || 0));
  const safeSeq = Math.max(1, Math.min(999, Number.parseInt(seqNumber, 10) || 1));
  const pagePart = String(safePage).padStart(2, '0');
  const seqPart = String(safeSeq).padStart(3, '0');
  const cleanExt = parseExtensionFromMimeOrName('', `file.${ext}`);
  return `${pagePart}-${seqPart}.${cleanExt}`;
}

export function buildRelativeMediaPath(projectSlug, pageNumber, seqNumber, ext = 'png') {
  const safeSlug = slugifyProjectName(projectSlug);
  const fileName = formatMediaFilename(pageNumber, seqNumber, ext);
  return `./images/${safeSlug}/${fileName}`;
}
