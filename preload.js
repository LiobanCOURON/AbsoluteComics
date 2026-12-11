const { contextBridge } = require('electron');

contextBridge.exposeInMainWorld('absoluteComics', {
  platform: process.platform,
  electronVersion: process.versions.electron,
});
