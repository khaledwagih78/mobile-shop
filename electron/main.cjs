const { rankLocalAnalysis } = require('./localAnalysis.cjs');
const { app, BrowserWindow, ipcMain, shell, Menu, dialog, net } = require('electron');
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

const { checkPortableUpdate } = require('./portableUpdate.cjs');
const isPortableCustomer = () => app.isPackaged && IS_SAAS_BUILD && !IS_TRIAL_BUILD && Boolean(process.env.PORTABLE_EXECUTABLE_FILE);
let portableCandidate = null;
let portableCheck = null;
let lastPortableNotice = null;
function refreshPortableUpdate() {
  if (!portableCheck) {
    portableCheck = checkPortableUpdate((...args) => net.fetch(...args), app.getVersion())
      .then(candidate => { portableCandidate = candidate; return candidate; })
      .catch(() => { portableCandidate = null; throw new Error('Portable update check failed'); })
      .finally(() => { portableCheck = null; });
  }
  return portableCheck;
}
async function openPortableDownload() {
  // No renderer-supplied URL. The only candidate is constructed and validated
  // from the official same-edition repository and stable tag in the main process.
  if (!isPortableCustomer() || !portableCandidate) return false;
  try {
    await shell.openExternal(portableCandidate.url);
    return true;
  } catch { return false; }
}
async function notifyPortableUpdate() {
  try {
    const candidate = await refreshPortableUpdate();
    if (!candidate || candidate.version === lastPortableNotice || !mainWindow || mainWindow.isDestroyed()) return;
    lastPortableNotice = candidate.version;
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: 'info',
      title: 'تحديث جديد متاح',
      message: 'في إصدار أحدث من نسخة ERP-SaaS المحمولة: ' + candidate.version,
      detail: 'زر التنزيل يفتح ملف النسخة المحمولة الرسمي. احفظ أي فاتورة مفتوحة قبل تشغيل الإصدار الجديد.',
      buttons: ['تنزيل التحديث', 'لاحقًا'],
      defaultId: 1, cancelId: 1, noLink: true,
    });
    if (response === 0) await openPortableDownload();
  } catch { /* Check again later without interrupting the shop. */ }
}

// --- Auto-update (installed app only): checks GitHub Releases, downloads in the
// background, and offers a restart to install. The repo is public, so no token
// is needed on the client. The portable build can't self-update — only the
// installer (nsis) target does. ---
let downloadReady = false;
const canUpdate = () => app.isPackaged && !IS_TRIAL_BUILD && !process.env.PORTABLE_EXECUTABLE_FILE && Boolean(identity.updateChannel);
function setupAutoUpdates() {
  if (!canUpdate()) return;
  const channel = identity.updateChannel;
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
    downloadReady = true;
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: 'info',
      buttons: ['إعادة التشغيل الآن', 'لاحقاً'],
      defaultId: 0,
      cancelId: 1,
      title: 'تحديث جديد جاهز',
      message: `تم تنزيل تحديث جديد${info && info.version ? ` (الإصدار ${info.version})` : ''}.`,
      detail: 'أنه عملك واحفظ أي فاتورة مفتوحة قبل إعادة التشغيل. يمكنك اختيار لاحقًا لتثبيته عند إغلاق البرنامج.',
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

  let ranking = false;
  ipcMain.handle('app:rank-local-analysis', async (event, input) => {
    if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) {
      return { status:'unavailable' };
    }
    // Only the packaged application's own file origin may use the AI bridge.
    const expected = require('node:url').pathToFileURL(path.join(__dirname, '../dist/index.html')).href;
    if (event.senderFrame.url.split('#')[0].split('?')[0] !== expected) return { status:'unavailable' };
    if (ranking) return { status:'busy' };
    ranking = true;
    try { return await rankLocalAnalysis(input); } finally { ranking = false; }
  });


  // Manual "check for updates" trigger (optional UI button can call this)
  ipcMain.handle('app:check-updates', async () => {
    if (!app.isPackaged || IS_TRIAL_BUILD || !identity.updateChannel) return 'disabled';
    if (process.env.PORTABLE_EXECUTABLE_FILE) {
      if (!isPortableCustomer()) return 'manual';
      try { return await refreshPortableUpdate() ? 'portable_ready' : 'current'; }
      catch { return 'error'; }
    }
    if (downloadReady) return 'ready';
    try {
      const result = await autoUpdater.checkForUpdates();
      if (downloadReady) return 'ready';
      if (result?.downloadPromise) {
        result.downloadPromise.catch(() => {}); // native updater reports download errors
        return 'downloading';
      }
      return result ? 'current' : 'disabled';
    } catch { return 'error'; }
  });

  ipcMain.handle('app:download-portable-update', () => openPortableDownload());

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
  if (isPortableCustomer()) {
    void notifyPortableUpdate();
    setInterval(notifyPortableUpdate, 4 * 60 * 60 * 1000);
  }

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
