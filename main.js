const { app, BrowserWindow, ipcMain, protocol, net } = require('electron');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

app.commandLine.appendSwitch('disable-http-cache');
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');
app.commandLine.appendSwitch('disable-gpu-disk-cache');

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'app',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
    },
  },
]);

let storageInstance = null;
let apiHandler = null;

function resolvePaths() {
  if (app.isPackaged) {
    const userData = app.getPath('userData');
    return {
      rootDir: userData,
      dataDir: path.join(userData, 'data'),
      imagesDir: path.join(userData, 'images'),
      workflowsDir: path.join(userData, 'workflows'),
      seedDir: path.join(__dirname, 'seed-assets'),
    };
  }
  return {
    rootDir: __dirname,
    dataDir: path.join(__dirname, 'data'),
    imagesDir: path.join(__dirname, 'images'),
    workflowsDir: path.join(__dirname, 'workflows'),
    seedDir: path.join(__dirname, 'seed-assets'),
  };
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 680,
    title: 'Absolute Comics',
    backgroundColor: '#F4F1EA',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  win.loadURL('app://local/index.html');
}

app.whenReady().then(async () => {
  const paths = resolvePaths();
  const { createStorage } = await import('./storage/db.mjs');
  const { createApiRouter } = await import('./storage/api-router.mjs');

  // Les workflows livrés avec l'app (dossier workflows/ embarqué) sont
  // copiés au démarrage dans le dossier utilisateur, fichiers manquants seulement.
  storageInstance = createStorage({
    ...paths,
    bundledWorkflowsDir: path.join(__dirname, 'workflows'),
  });  apiHandler = createApiRouter(storageInstance);

  protocol.handle('app', (request) => {
    const url = new URL(request.url);
    let pathname = decodeURIComponent(url.pathname);
    if (pathname === '/') pathname = '/index.html';

    let baseDir = path.join(__dirname, 'renderer');
    let relPath = pathname;

    if (pathname.startsWith('/shared/')) {
      baseDir = path.join(__dirname, 'shared');
      relPath = pathname.slice('/shared'.length);
    } else if (pathname.startsWith('/images/')) {
      baseDir = paths.imagesDir;
      relPath = pathname.slice('/images'.length);
    }

    const target = path.resolve(baseDir, `.${relPath}`);
    if (!target.startsWith(baseDir)) {
      return new Response('Forbidden', { status: 403 });
    }
    return net.fetch(pathToFileURL(target).toString());
  });

  ipcMain.handle('ac:request', async (_event, payload = {}) => {
    if (!apiHandler) {
      return { status: 500, data: { error: 'Backend non initialisé.' } };
    }
    return apiHandler(payload.method, payload.path, payload.body);
  });

  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (storageInstance) {
    try {
      storageInstance.close();
    } catch {
      // Ignore on shutdown
    }
  }
  if (process.platform !== 'darwin') app.quit();
});
