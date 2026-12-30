'use strict';

const { contextBridge, ipcRenderer } = require('electron');

// 启动时同步取一次磁盘上的 state.json（由主进程读取），供渲染层作为初始状态
let initialState = '';
try {
  initialState = ipcRenderer.sendSync('lottery:get-initial-state') || '';
} catch (e) {
  initialState = '';
}

contextBridge.exposeInMainWorld('lotteryDesktop', {
  isDesktop: true,
  platform: process.platform,
  initialState,

  // 状态持久化 + 跨窗口同步
  saveState: json => ipcRenderer.send('lottery:save-state', json),
  sendCommand: cmd => ipcRenderer.send('lottery:command', cmd),
  uiChanged: payload => ipcRenderer.send('lottery:ui-changed', payload),
  onStateChanged: cb => ipcRenderer.on('lottery:state-changed', (_e, json) => cb(json)),
  onCommand: cb => ipcRenderer.on('lottery:command', (_e, cmd) => cb(cmd)),
  onUiChanged: cb => ipcRenderer.on('lottery:ui-changed', (_e, payload) => cb(payload)),

  // 窗口 / 全屏
  openWindow: route => ipcRenderer.send('lottery:open-window', route),
  toggleFullscreen: () => ipcRenderer.send('lottery:toggle-fullscreen'),

  // 文件对话框 / 打印
  saveFile: opts => ipcRenderer.invoke('lottery:save-file', opts),
  openFile: opts => ipcRenderer.invoke('lottery:open-file', opts),
  printHtml: html => ipcRenderer.send('lottery:print-html', html),
});
