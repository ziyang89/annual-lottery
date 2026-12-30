'use strict';

const { app, BrowserWindow, ipcMain, Menu, dialog, shell, screen } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

/* ------------------------- 数据目录 ------------------------- */
// 默认使用 %APPDATA%/AnnualLottery（避免中文路径带来的兼容问题）；可用环境变量覆盖（测试/便携）
if (process.env.LOTTERY_DATA_DIR) {
  app.setPath('userData', process.env.LOTTERY_DATA_DIR);
} else {
  app.setPath('userData', path.join(app.getPath('appData'), 'AnnualLottery'));
}

const RENDERER = path.join(__dirname, '..', 'renderer', 'index.html');
const APP_ICON = path.join(__dirname, '..', 'build', 'icon.ico');
// 现场通常需要背景音乐自动播放，允许无需用户手势（必须在 ready 之前设置）
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
const STATE_FILE = () => path.join(app.getPath('userData'), 'state.json');
const BACKUP_DIR = () => path.join(app.getPath('userData'), 'backups');
const MAX_BACKUPS = 20;
let lastBackupAt = 0;

let screenWin = null;
let controlWin = null;
let adminWin = null;

/* ------------------------- 本地状态文件 ------------------------- */
function ensureDirs() {
  try {
    fs.mkdirSync(app.getPath('userData'), { recursive: true });
    fs.mkdirSync(BACKUP_DIR(), { recursive: true });
  } catch (e) {}
}

function readStateFile() {
  try {
    return fs.readFileSync(STATE_FILE(), 'utf8');
  } catch (e) {
    return '';
  }
}

function writeStateAtomic(json) {
  try {
    ensureDirs();
    const tmp = STATE_FILE() + '.tmp';
    fs.writeFileSync(tmp, json, 'utf8');
    fs.renameSync(tmp, STATE_FILE());
  } catch (e) {
    console.error('[state] write failed:', e && e.message);
  }
}

function rotateBackup(force) {
  const now = Date.now();
  if (!force && now - lastBackupAt < 60000) return;
  lastBackupAt = now;
  try {
    ensureDirs();
    const src = STATE_FILE();
    if (!fs.existsSync(src)) return;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    fs.copyFileSync(src, path.join(BACKUP_DIR(), `state-${stamp}.json`));
    const files = fs.readdirSync(BACKUP_DIR())
      .filter(f => f.startsWith('state-') && f.endsWith('.json'))
      .sort();
    while (files.length > MAX_BACKUPS) {
      const f = files.shift();
      try { fs.unlinkSync(path.join(BACKUP_DIR(), f)); } catch (e) {}
    }
  } catch (e) {}
}

/* ------------------------- 窗口 ------------------------- */
function createWindow(route, opts) {
  const options = opts || {};
  const win = new BrowserWindow({
    width: options.width || 1440,
    height: options.height || 900,
    minWidth: 1024,
    minHeight: 640,
    backgroundColor: '#07080c',
    title: options.title || '年会抽奖',
    icon: fs.existsSync(APP_ICON) ? APP_ICON : undefined,
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
      backgroundThrottling: false,
    },
  });
  win.once('ready-to-show', () => win.show());
  win.loadFile(RENDERER, { hash: route });

  // 渲染层 window.open（如控制台「打开大屏窗口」）统一交给主进程创建/聚焦大屏窗口
  win.webContents.setWindowOpenHandler(() => {
    createScreenWindow();
    return { action: 'deny' };
  });
  // 禁止跳到外部页面
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('file://')) e.preventDefault();
  });
  return win;
}

function focusOrCreate(existing, creator) {
  if (existing && !existing.isDestroyed()) {
    if (existing.isMinimized()) existing.restore();
    existing.show();
    existing.focus();
    return existing;
  }
  return creator();
}

function createScreenWindow() {
  return focusOrCreate(screenWin, () => {
    const display = screen.getPrimaryDisplay();
    const wa = display.workAreaSize;
    screenWin = createWindow('/', {
      width: Math.min(1600, wa.width),
      height: Math.min(900, wa.height),
      title: '年会抽奖 · 大屏',
    });
    screenWin.on('closed', () => { screenWin = null; });
    return screenWin;
  });
}

function createControlWindow() {
  return focusOrCreate(controlWin, () => {
    controlWin = createWindow('/control', { width: 1440, height: 900, title: '年会抽奖 · 控制台' });
    controlWin.on('closed', () => { controlWin = null; });
    return controlWin;
  });
}

function createAdminWindow() {
  return focusOrCreate(adminWin, () => {
    adminWin = createWindow('/admin', { width: 1440, height: 920, title: '年会抽奖 · 管理后台' });
    adminWin.on('closed', () => { adminWin = null; });
    return adminWin;
  });
}

function broadcast(channel, payload, excludeSender) {
  BrowserWindow.getAllWindows().forEach(w => {
    if (w.isDestroyed()) return;
    if (excludeSender && w.webContents === excludeSender) return;
    try { w.webContents.send(channel, payload); } catch (e) {}
  });
}

/* ------------------------- IPC ------------------------- */
function setupIpc() {
  ipcMain.on('lottery:get-initial-state', e => {
    e.returnValue = readStateFile();
  });

  ipcMain.on('lottery:save-state', (e, json) => {
    if (typeof json !== 'string' || !json || json.length > 20 * 1024 * 1024) return;
    writeStateAtomic(json);
    rotateBackup(false);
    broadcast('lottery:state-changed', json, e.sender);
  });

  ipcMain.on('lottery:command', (e, cmd) => {
    if (!cmd || typeof cmd !== 'object') return;
    broadcast('lottery:command', cmd, e.sender);
  });

  ipcMain.on('lottery:ui-changed', (e, payload) => {
    broadcast('lottery:ui-changed', payload, e.sender);
  });

  ipcMain.on('lottery:open-window', (_e, route) => {
    if (route === 'screen') createScreenWindow();
    else if (route === 'control') createControlWindow();
    else if (route === 'admin') createAdminWindow();
  });

  ipcMain.on('lottery:toggle-fullscreen', e => {
    const win = BrowserWindow.fromWebContents(e.sender);
    if (win) win.setFullScreen(!win.isFullScreen());
  });

  ipcMain.handle('lottery:save-file', async (e, opts) => {
    const o = opts || {};
    const win = BrowserWindow.fromWebContents(e.sender);
    try {
      const { canceled, filePath } = await dialog.showSaveDialog(win, {
        title: o.title || '保存文件',
        defaultPath: o.defaultName || 'export',
        filters: o.filters || [{ name: '所有文件', extensions: ['*'] }],
      });
      if (canceled || !filePath) return { ok: false, canceled: true };
      const buf = o.encoding === 'base64'
        ? Buffer.from(String(o.content || ''), 'base64')
        : Buffer.from(String(o.content || ''), 'utf8');
      fs.writeFileSync(filePath, buf);
      return { ok: true, filePath };
    } catch (err) {
      return { ok: false, error: String((err && err.message) || err) };
    }
  });

  ipcMain.handle('lottery:open-file', async (e, opts) => {
    const o = opts || {};
    const win = BrowserWindow.fromWebContents(e.sender);
    try {
      const { canceled, filePaths } = await dialog.showOpenDialog(win, {
        title: o.title || '打开文件',
        filters: o.filters || [{ name: '所有文件', extensions: ['*'] }],
        properties: ['openFile'],
      });
      if (canceled || !filePaths || !filePaths.length) return { ok: false, canceled: true };
      const filePath = filePaths[0];
      const content = fs.readFileSync(filePath, 'utf8');
      return { ok: true, filePath, name: path.basename(filePath), content };
    } catch (err) {
      return { ok: false, error: String((err && err.message) || err) };
    }
  });

  ipcMain.on('lottery:print-html', (_e, html) => {
    if (typeof html !== 'string' || !html) return;
    try {
      const printWin = new BrowserWindow({ show: false, width: 900, height: 1200 });
      printWin.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
      printWin.webContents.once('did-finish-load', () => {
        printWin.webContents.print({ silent: false, printBackground: true }, () => {
          try { if (!printWin.isDestroyed()) printWin.close(); } catch (e) {}
        });
      });
    } catch (e) {}
  });
}

/* ------------------------- 菜单 ------------------------- */
function buildMenu() {
  const template = [
    {
      label: '文件',
      submenu: [
        { label: '打开大屏窗口', accelerator: 'CmdOrCtrl+Shift+S', click: () => createScreenWindow() },
        { label: '打开控制台', accelerator: 'CmdOrCtrl+Shift+C', click: () => createControlWindow() },
        { label: '打开管理后台', accelerator: 'CmdOrCtrl+Shift+A', click: () => createAdminWindow() },
        { type: 'separator' },
        { label: '打开数据目录', click: () => shell.openPath(app.getPath('userData')) },
        { type: 'separator' },
        { label: '退出', role: 'quit' },
      ],
    },
    {
      label: '编辑',
      submenu: [
        { label: '撤销', role: 'undo' },
        { label: '重做', role: 'redo' },
        { type: 'separator' },
        { label: '剪切', role: 'cut' },
        { label: '复制', role: 'copy' },
        { label: '粘贴', role: 'paste' },
        { label: '全选', role: 'selectAll' },
      ],
    },
    {
      label: '视图',
      submenu: [
        {
          label: '切换全屏',
          accelerator: 'F11',
          click: () => {
            const w = BrowserWindow.getFocusedWindow();
            if (w) w.setFullScreen(!w.isFullScreen());
          },
        },
        { label: '重新加载', role: 'reload' },
        { label: '开发者工具', role: 'toggleDevTools', accelerator: 'F12' },
        { type: 'separator' },
        { label: '实际大小', role: 'resetZoom' },
        { label: '放大', role: 'zoomIn' },
        { label: '缩小', role: 'zoomOut' },
      ],
    },
    {
      label: '帮助',
      submenu: [
        {
          label: '关于',
          click: () => {
            dialog.showMessageBox({
              type: 'info',
              title: '关于',
              message: '年会抽奖',
              detail: `版本 ${app.getVersion()}\n本地运行、离线可用，数据保存在本机。\n\n数据目录：${app.getPath('userData')}`,
            });
          },
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/* ------------------------- 启动 ------------------------- */
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const w = BrowserWindow.getFocusedWindow() || controlWin || screenWin;
    if (w && !w.isDestroyed()) {
      if (w.isMinimized()) w.restore();
      w.show();
      w.focus();
    }
  });

  app.whenReady().then(() => {
    ensureDirs();
    setupIpc();
    buildMenu();
    createControlWindow();
  });

  app.on('before-quit', () => {
    rotateBackup(true);
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createControlWindow();
  });
}
