'use strict';

// electron-builder afterPack 钩子：
// 在 Windows 上无法解压 winCodeSign（含 macOS 符号链接、无权限）时，
// 用自带的 rcedit 给打包后的 exe 设置图标与版本信息。
const path = require('node:path');
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');

module.exports = async function afterPack(context) {
  if (context.electronPlatformName !== 'win32') return;
  const appOutDir = context.appOutDir;
  const productName = context.packager.appInfo.productFilename;
  const exePath = path.join(appOutDir, `${productName}.exe`);
  const rcedit = path.join(__dirname, 'rcedit-x64.exe');
  const icon = path.join(__dirname, 'icon.ico');
  if (!fs.existsSync(exePath) || !fs.existsSync(rcedit) || !fs.existsSync(icon)) {
    console.warn('[afterPack] skip rcedit: missing exe / rcedit / icon');
    return;
  }
  const rawVersion = String(context.packager.appInfo.version || '0.2.0');
  const parts = rawVersion.split('.').map(n => parseInt(n, 10) || 0);
  while (parts.length < 4) parts.push(0);
  const fileVersion = parts.slice(0, 4).join('.');
  execFileSync(rcedit, [
    exePath,
    '--set-icon', icon,
    '--set-version-string', 'ProductName', '年会抽奖',
    '--set-version-string', 'FileDescription', '年会抽奖 · 本地离线抽奖软件',
    '--set-version-string', 'CompanyName', 'Annual Lottery',
    '--set-version-string', 'LegalCopyright', 'Copyright © 2026 Annual Lottery',
    '--set-file-version', fileVersion,
    '--set-product-version', fileVersion,
  ], { stdio: 'inherit' });
  console.log('[afterPack] rcedit applied:', exePath);
  // 清理复制出来的原始 electron.exe，避免目录里出现两份 ~190MB 的主程序
  const originalExe = path.join(appOutDir, 'electron.exe');
  if (fs.existsSync(originalExe) && path.resolve(originalExe) !== path.resolve(exePath)) {
    try { fs.unlinkSync(originalExe); } catch (e) {}
  }
};
