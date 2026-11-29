const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  isElectron: true,
  platform: process.platform,
  print: (options) => ipcRenderer.invoke('app:print', options),
  getAppVersion: () => ipcRenderer.invoke('app:get-version'),
  openExternal: (url) => ipcRenderer.invoke('app:open-external', url),

  // local integration API (باقة الشركات)
  apiServer: {
    start: (port) => ipcRenderer.invoke('api:server-start', port),
    stop: () => ipcRenderer.invoke('api:server-stop'),
    status: () => ipcRenderer.invoke('api:server-status'),
    onRequest: (cb) => {
      const handler = (_e, payload) => cb(payload);
      ipcRenderer.on('api:request', handler);
      return () => ipcRenderer.removeListener('api:request', handler);
    },
    respond: (payload) => ipcRenderer.send('api:response', payload),
  },
});
