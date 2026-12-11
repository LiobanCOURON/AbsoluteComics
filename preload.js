const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('absoluteComics', {
  platform: process.platform,
  electronVersion: process.versions.electron,
  invoke: (method, path, body) =>
    ipcRenderer.invoke('ac:request', { method, path, body }),
});
