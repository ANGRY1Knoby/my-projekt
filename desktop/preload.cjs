'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('mythosDesktop', Object.freeze({
  pickDirectory: (title) => ipcRenderer.invoke('mythos:pick-directory', title),
  openPath: (targetPath) => ipcRenderer.invoke('mythos:open-path', targetPath),
  setDataDirectory: (targetPath, migrate) => ipcRenderer.invoke('mythos:set-data-directory', { targetPath, migrate }),
  restart: () => ipcRenderer.invoke('mythos:restart'),
}));
