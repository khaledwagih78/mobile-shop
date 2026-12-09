const { app, BrowserWindow, ipcMain, shell, Menu, dialog } = require('electron');
const path = require('path');
const { autoUpdater } = require('electron-updater');
const { createApiServer } = require('./apiServer.cjs');

// Trial/demo builds stamp `trial:true` into the packaged package.json (via
// electron-builder `-c.extraMetadata.trial=true`). Such a build must NEVER
// auto-update — an update would silently replace it with the full edition.
let IS_TRIAL_BUILD = false;
try { IS_TRIAL_BUILD = require('../package.json').trial === true; } catch { /* owner build — no flag */ }
// Customer (multi-tenant SaaS) builds stamp `saas:true`. They auto-update from
// their own channel (saas.yml), never the owner's latest.yml — see setupAutoUpdates.
let IS_SAAS_BUILD = false;
try { IS_SAAS_BUILD = require('../package.json').saas === true; } catch { /* not a SaaS build */ }

// ---- local integration API bridge (باقة الشركات) ----
// The data and routing live in the RENDERER (IndexedDB). The HTTP server runs
// here in main, so each request is forwarded to the renderer over IPC and its
// JSON reply is sent back. Server is off until the renderer asks to start it.
let apiServer = null;
const apiPending = new Map();

function handleApiRequest(req) {
  if (!mainWindow || mainWindow.webContents.isDestroyed()) {
    const e = new Error('no window'); e.code = 'NO_WINDOW'; throw e;
  }
  const reqId = `${Date.now()}_${Math.random().toString(36).slice(2)}`;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      apiPending.delete(reqId);
      const e = new Error('timeout'); e.code = 'TIMEOUT'; reject(e);
    }, 8000);
    apiPending.set(reqId, { resolve, timer });
    mainWindow.webContents.send('api:request', { reqId, req });
  });
}

function ensureApiServer() {
  if (!apiServer) apiServer = createApiServer({ handle: handleApiRequest });
  return apiServer;
}

// --- Auto-update (installed app only): checks GitHub Releases, downloads in the
// background, and offers a restart to install. The repo is public, so no token
// is needed on the client. The portable build can't self-update — only the
// installer (nsis) target does. ---
function setupAutoUpdates() {
  if (!app.isPackaged) return; // skip during `electron:start` / dev
  if (IS_TRIAL_BUILD) return;  // trial builds never self-update to the full edition
  const channel = identity.updateChannel;
  if (!channel) return;
  // Customer builds read ONLY saas.yml, the owner build ONLY latest.yml — one repo,
  // two separate feeds (see electron-builder.saas.cjs). Set in code too, so a
  // wrong app-update.yml can never point a customer copy at the owner feed.
  if (channel !== 'latest') {
    autoUpdater.channel = channel;
    autoUpdater.allowDowngrade = false; // setting channel turns this on; never go back a version
  }
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;

  autoUpdater.on('update-downloaded', async (info) => {
    if (!mainWindow) return;
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: 'info',
      buttons: ['إعادة التشغيل الآن', 'لاحقاً'],
      defaultId: 0,
      cancelId: 1,
      title: 'تحديث جديد جاهز',
      message: `تم تنزيل تحديث جديد${info && info.version ? ` (الإصدار ${info.version})` : ''}.`,
      detail: 'سيتم تثبيت التحديث عند إعادة تشغيل البرنامج.',
      noLink: true,
    });
    if (response === 0) autoUpdater.quitAndInstall();
  });

  autoUpdater.on('error', (err) => console.warn('[updater]', (err && err.message) || err));

  autoUpdater.checkForUpdatesAndNotify().catch((e) => console.warn('[updater] check failed:', e && e.message));
  // re-check every 4 hours while the app stays open
  setInterval(() => autoUpdater.checkForUpdates().catch(() => {}), 4 * 60 * 60 * 1000);
}

// Ensure single instance
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
}

let mainWindow = null;

// Isolate and persist data in a dedicated AppData directory — one PER EDITION
// (owner / trial / customer), so editions on the same PC never see each other's
// data. The owner edition keeps its original folder. See appIdentity.cjs.
const { appIdentity } = require('./appIdentity.cjs');
const identity = appIdentity({ saas: IS_SAAS_BUILD, trial: IS_TRIAL_BUILD });
app.setName(identity.name);
const customUserData = path.join(app.getPath('appData'), identity.dataDir);
app.setPath('userData', customUserData);

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1366,
    height: 840,
    minWidth: 1024,
    minHeight: 640,
    title: 'نظام إدارة الأعمال المتكامل',
    backgroundColor: '#f2f5f6',
    icon: path.join(__dirname, '../public/icon-512.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      webSecurity: true,
      spellcheck: false,
    },
  });

  // Hide default menu bar, but allow Alt key to show if needed or full removal
  Menu.setApplicationMenu(null);

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    mainWindow.loadURL(devUrl);
    mainWindow.webContents.openDevTools({ mode: 'detach' });
  } else {
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
  }

  // Open external links in user's default browser
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http:') || url.startsWith('https:') || url.startsWith('mailto:')) {
      shell.openExternal(url);
      return { action: 'deny' };
    }
    return { action: 'allow' };
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// Second instance focus handler
app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

app.whenReady().then(() => {
  // IPC Handlers
  ipcMain.handle('app:get-version', () => app.getVersion());

  // Manual "check for updates" trigger (optional UI button can call this)
  ipcMain.handle('app:check-updates', () => (app.isPackaged ? autoUpdater.checkForUpdates().catch(() => null) : null));

  ipcMain.handle('app:open-external', async (_, url) => {
    await shell.openExternal(url);
    return true;
  });

  ipcMain.handle('app:print', async (_, options = {}) => {
    if (!mainWindow) return false;
    return new Promise((resolve) => {
      mainWindow.webContents.print(
        {
          silent: options.silent || false,
          printBackground: true,
          deviceName: options.deviceName || '',
        },
        (success, failureReason) => {
          if (!success) console.warn('[electron:print] failed:', failureReason);
          resolve(success);
        }
      );
    });
  });

  // local integration API: renderer drives start/stop and answers each request
  ipcMain.handle('api:server-start', async (_e, port) => {
    try {
      const r = await ensureApiServer().start(port);
      return { running: true, port: r.port };
    } catch (e) {
      return { running: false, error: e && e.code === 'EADDRINUSE' ? 'المنفذ مستخدم بالفعل من برنامج آخر' : (e && e.message) || 'فشل تشغيل الخادم' };
    }
  });
  ipcMain.handle('api:server-stop', async () => {
    if (apiServer) await apiServer.stop();
    return { running: false };
  });
  ipcMain.handle('api:server-status', async () => ({
    running: !!(apiServer && apiServer.running),
    port: apiServer ? apiServer.port : null,
  }));
  ipcMain.on('api:response', (_e, msg) => {
    const p = msg && apiPending.get(msg.reqId);
    if (!p) return;
    clearTimeout(p.timer);
    apiPending.delete(msg.reqId);
    p.resolve({ status: msg.status, body: msg.body });
  });

  createWindow();
  setupAutoUpdates();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('before-quit', () => {
  if (apiServer) apiServer.stop().catch(() => {});
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
