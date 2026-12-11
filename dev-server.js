const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';
const ROOT_DIR = __dirname;
const RENDERER_DIR = path.join(ROOT_DIR, 'renderer');
const SHARED_DIR = path.join(ROOT_DIR, 'shared');
const IMAGES_DIR = path.join(ROOT_DIR, 'images');

const MAX_BODY_BYTES = 30 * 1024 * 1024;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ico': 'image/x-icon',
};

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('Fichier trop volumineux (max 30 Mo).'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new Error('Corps JSON invalide.'));
      }
    });
    req.on('error', reject);
  });
}

function sendFile(res, baseDir, relPath, fallbackToIndex = false) {
  const resolvedPath = path.resolve(baseDir, `.${relPath}`);
  if (!resolvedPath.startsWith(baseDir)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  fs.stat(resolvedPath, (statErr, stats) => {
    const filePath =
      !statErr && stats.isFile()
        ? resolvedPath
        : fallbackToIndex
        ? path.join(RENDERER_DIR, 'index.html')
        : null;

    if (!filePath) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }

    fs.readFile(filePath, (readErr, data) => {
      if (readErr) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
        return;
      }

      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Cache-Control': 'no-store',
      });
      res.end(data);
    });
  });
}

async function start() {
  const { createStorage } = await import('./storage/db.mjs');
  const { createApiRouter } = await import('./storage/api-router.mjs');

  const storage = createStorage({ rootDir: ROOT_DIR });
  const handleApi = createApiRouter(storage);

  const server = http.createServer(async (req, res) => {
    const urlPath = (req.url || '/').split('?')[0];
    let safePath;
    try {
      safePath = decodeURIComponent(urlPath);
    } catch {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Bad Request');
      return;
    }

    if (safePath.startsWith('/api/')) {
      try {
        const body =
          req.method === 'POST' || req.method === 'PATCH' || req.method === 'PUT'
            ? await readJsonBody(req)
            : {};
        const result = await handleApi(req.method, safePath, body);
        res.writeHead(result.status, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(JSON.stringify(result.data));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: err.message }));
      }
      return;
    }

    if (safePath.startsWith('/shared/')) {
      sendFile(res, SHARED_DIR, safePath.slice('/shared'.length), false);
      return;
    }

    if (safePath.startsWith('/images/')) {
      sendFile(res, IMAGES_DIR, safePath.slice('/images'.length), false);
      return;
    }

    if (safePath === '/') {
      safePath = '/index.html';
    }
    sendFile(res, RENDERER_DIR, safePath, true);
  });

  server.listen(PORT, HOST, () => {
    console.log(`Absolute Comics dev server listening on http://${HOST}:${PORT}`);
  });
}

start().catch((err) => {
  console.error('Failed to start Absolute Comics server:', err);
  process.exit(1);
});
