# 年会抽奖 · Windows 桌面版（Electron）

本地运行、离线可用的年会抽奖软件。功能与 `prototype/` 的 v2 原型一致，并增加了桌面端能力：独立窗口、本地 `state.json` 原子写入与自动备份、系统菜单、保存对话框、打印。

## 运行（开发）

```bash
cd annual-lottery
npm install        # 国内网络可加 ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/
npm start
```

启动后默认打开**控制台窗口**；点击「打开大屏窗口」或菜单「文件 → 打开大屏窗口」即可弹出大屏窗口（可拖到投影屏，按 `F` / `F11` 全屏）。菜单「文件 → 打开管理后台」打开管理窗口。

## 打包 Windows 版本

```bash
npm run pack       # 仅生成免安装目录 dist/win-unpacked/
npm run dist       # 生成 NSIS 安装包 + 绿色便携版（dist/）
```

国内网络可先设置：

```bash
set ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/
```

产物（`dist/`）：
- `AnnualLottery-0.2.0-x64.exe`（NSIS 安装包，约 82MB，可选安装目录、创建桌面快捷方式）
- `AnnualLottery-0.2.0-portable.exe`（绿色便携版，约 82MB，双击即用）
- `win-unpacked/`（免安装目录，约 270MB，主程序 `年会抽奖.exe`）

打包说明：
- `electronDist` 指向 `node_modules/electron/dist`，打包时无需再次下载 Electron。
- 当前环境无法解压 `winCodeSign`（压缩包含 macOS 符号链接、Windows 无权限创建），因此 `win.signAndEditExecutable=false`，由 `build/afterPack.js` 钩子调用 `build/rcedit-x64.exe` 给 exe 写入图标与版本信息；NSIS 安装包/便携版图标由 `nsis.installerIcon` 指定为 `build/icon.ico`。
- 未做代码签名：首次运行 Windows SmartScreen 可能提示「更多信息 → 仍要运行」；正式分发建议购买代码签名证书。

## 三个窗口

| 窗口 | 入口 | 说明 |
|---|---|---|
| 控制台（默认打开） | `#/control` | 选项、本轮人数、开始/停止、本轮中奖（领取 / 作废 / 补抽）、现场工具（临时加奖 / 彩排 / 演示模式）、奖项进度 |
| 大屏 | `#/` | 3D 球体姓名墙、奖项进度卡、开始抽奖、揭晓层、更多菜单；演示模式下隐藏全部操作入口与鼠标指针 |
| 管理后台 | `#/admin` | 人员管理（Excel/CSV 导入预检、分组、启停）、奖项配置、中奖记录、受控模式、备份与恢复、操作日志、系统设置（分场景音乐）、操作说明 |

窗口间通过主进程 IPC 实时同步：状态变更（`saveState` 150ms 防抖）广播到其它窗口并原子写入 `state.json`；控制台命令（start/stop/skip/replay/redraw/demo）经主进程转发给大屏窗口。

## 功能清单（与原型 v2 对齐）

- **抽奖**：3D 球体、加密随机（`crypto.getRandomValues` + Fisher-Yates）、一人一次去重、本轮人数可临时改（1 至剩余名额）、先定后演
- **现场流程**：弃奖 / 作废并重抽（名额回填）、补抽 1 人、标记领取（待领取 / 已领取）、临时加奖、彩排模式（独立进度）、演示模式（隐藏操作与指针）、撤销整轮、重放揭晓
- **名单**：Excel（`.xlsx/.xls`，内置 SheetJS 离线解析）/ CSV / TXT 导入 + 模板下载 + 编码识别、导入预检（异常 / 冲突 / 空行 / 预览 / 4 种导入模式）、分组、启用停用、搜索
- **奖项**：名称 / 总人数 / 单次抽取数 / 可重复 / 奖品描述 / 参与分组 / 分组名额（如 `技术部:2,市场部:1`）
- **受控模式**（默认关闭，显式开关 + 审计日志）：必中奖项、禁止中奖、权重 1–10
- **氛围**：三套舞台主题、分场景背景音乐（暖场 / 抽奖中 / 揭晓，可关闭 / 内置合成 / 上传本地音频）、音乐与音效音量分轨、滚动音效、撒花、全屏
- **数据**：本地 `state.json` 原子写入 + `backups/` 自动备份（最多 20 份，每分钟一份）；应用内快照（最多 10 份）可恢复；配置 JSON 导出 / 导入；操作日志（最多 500 条）
- **导出**：中奖记录 CSV / Excel、模板下载（走系统保存对话框）、打印中奖名单

## 大屏快捷键

- `空格` / `回车` / `PageUp` / `PageDown`：开始 / 停止（兼容 PPT 翻页笔）；揭晓层打开时为「继续」
- `F` / `F11`：全屏切换
- `R`：复位球体视角
- `D`：切换演示模式
- `Esc`：退出演示模式 / 关闭揭晓层 / 关闭更多菜单

菜单：`文件`（打开大屏 / 控制台 / 管理后台、打开数据目录、退出）、`编辑`、`视图`（切换全屏 F11、重新加载、开发者工具 F12、缩放）、`帮助`（关于）。

## 数据目录

默认：`%APPDATA%\AnnualLottery\`

```
%APPDATA%\AnnualLottery\
├─ state.json            当前完整状态（名单 / 奖项 / 中奖记录 / 设置 / 日志 / 彩排记录）
└─ backups\state-*.json  自动备份（最多 20 份）
```

- 可用环境变量 `LOTTERY_DATA_DIR` 覆盖数据目录（便携 / 测试用）。
- 渲染层 `localStorage` 仍作为缓存使用（大屏心跳、UI 状态、应用内快照、音频 IndexedDB）；启动时优先以磁盘 `state.json` 为准。
- 换电脑：复制 `state.json`，或在「备份与恢复」中导出配置 JSON 再导入。

## 目录结构

```
annual-lottery/
├─ package.json            electron-builder 配置（NSIS + portable，本地 electronDist）
├─ electron/
│  ├─ main.js              主进程：多窗口、菜单、IPC 广播、state.json 原子写入与备份、保存/打开对话框、打印
│  └─ preload.js           桌面桥：window.lotteryDesktop（状态同步、命令、窗口、保存文件、打印）
├─ build/
│  ├─ icon.ico / icon.png  应用图标（深色圆角底 + 金色光环）
│  ├─ afterPack.js         afterPack 钩子：用 rcedit 写入 exe 图标与版本信息
│  └─ rcedit-x64.exe       rcedit（来自 electron-builder 的 winCodeSign 包）
└─ renderer/
   ├─ index.html           三端页面 + 通用弹窗
   ├─ styles.css           三套主题与全部样式
   ├─ app.js               业务逻辑（与 prototype/app.js 同源，增加了桌面桥分支）
   └─ vendor/xlsx.full.min.js  SheetJS（离线 Excel 解析 / 导出）
```

## 说明与后续

- 渲染层代码与 `prototype/` 基本同源：`isDesktop` 为真时走 IPC 同步、`state.json` 持久化、系统保存对话框与打印；在浏览器里仍可降级运行（storage 事件同步、localStorage 存储）。
- 后续可做（P1/P2）：头像与奖品图片、每奖项独立舞台与音乐、更多舞台动效、公证卡可验证公平、中奖战报海报、手机扫码签到 / 弹幕 / 核销、多语言、多场次、代码签名与自动更新。

## License

[MIT + No Capture License (MITNC-1.1)](LICENSE) © 2026 ziyang89

`NC` 指 **No Capture**（而非 NonCommercial）：个人与商业使用均可，同时保留文本与数据挖掘权利，排除存在「非对称研究限制」或「非对称 VIP 门槛」行为的 AI 实验室受控集团。协议原文与说明见 [the-shop/mitnc](https://github.com/the-shop/mitnc)。
