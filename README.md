# 年会抽奖 · Annual Lottery

本地运行、离线可用的年会抽奖软件：**Windows 桌面版（Electron）** + **Web 原型** + **需求调研文档**。
大屏 3D 球体姓名墙、主持控制台、管理后台三窗口协同，覆盖「名单导入 → 奖项配置 → 抽奖揭晓 → 领奖核销 → 备份恢复」全流程。

![大屏揭晓](docs/images/screen-reveal.png)

## 功能特性

- **3D 球体抽奖**：加密随机（`crypto.getRandomValues` + Fisher-Yates）、一人一次去重、多人同抽、本轮人数可临时修改（1 至剩余名额）、先定后演
- **现场流程**：弃奖 / 作废并重抽（名额回填）、补抽 1 人、标记领取（待领取 / 已领取）、临时加奖、彩排模式（独立进度）、演示模式（隐藏操作与鼠标指针）、撤销整轮、重放揭晓
- **名单管理**：Excel（`.xlsx/.xls`，内置 SheetJS 离线解析）/ CSV / TXT 导入、模板下载、编码识别、导入预检（异常 / 冲突 / 空行 / 4 种导入模式）、分组、启用停用、搜索
- **奖项配置**：名称 / 总人数 / 单次抽取数 / 可重复 / 奖品描述 / 参与分组 / 分组名额（如 `技术部:2,市场部:1`）
- **受控模式**（默认关闭，显式开关 + 审计日志）：必中奖项、禁止中奖、权重 1–10
- **氛围**：三套舞台主题（暗金 / 红金 / 深蓝）、分场景背景音乐（暖场 / 抽奖中 / 揭晓，可关闭 / 内置合成 / 上传本地音频）、音乐与音效音量分轨、滚动音效、撒花、全屏
- **数据与安全**：本地 `state.json` 原子写入 + 自动备份（20 份）+ 应用内快照（10 份）+ 配置 JSON 导出 / 导入 + 操作日志（500 条）
- **导出**：中奖记录 CSV / Excel、打印中奖名单

## 界面截图

| 控制台 | 管理后台 · 人员 |
| --- | --- |
| ![控制台](docs/images/control.png) | ![管理后台](docs/images/admin-people.png) |

| 管理后台 · 奖项 | 大屏揭晓 |
| --- | --- |
| ![奖项配置](docs/images/admin-prizes.png) | ![大屏揭晓](docs/images/screen-reveal.png) |

## 目录结构

```
.
├─ annual-lottery/        Windows 桌面版（Electron 33 + 原生前端 + SheetJS）
│  ├─ electron/           主进程（多窗口 / 菜单 / IPC / state.json 持久化与备份）与 preload 桌面桥
│  ├─ renderer/           大屏 / 控制台 / 管理后台（与 Web 原型同源，带桌面桥分支）
│  ├─ build/              应用图标、afterPack 钩子、rcedit
│  └─ README.md           运行、打包、数据目录说明
├─ prototype/             Web 原型（零构建，浏览器直接打开）
├─ docs/                  调研报告与界面截图
│  ├─ 年会抽奖软件需求调研报告.md
│  ├─ 年会抽奖功能补充调研与差距清单.md
│  └─ images/
├─ LICENSE                MIT + No Capture License (MITNC-1.1)
└─ README.md
```

## 快速开始

### 运行桌面版（开发）

```bash
cd annual-lottery
npm install        # 国内网络可加 ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/
npm start
```

启动后默认打开**控制台窗口**：点击「打开大屏窗口」或菜单「文件 → 打开大屏窗口」弹出大屏（按 `F` / `F11` 全屏）；菜单「文件 → 打开管理后台」打开管理窗口。

### 打包 Windows 版本

```bash
cd annual-lottery
npm run pack       # 免安装目录 dist/win-unpacked/
npm run dist       # NSIS 安装包 + 绿色便携版（dist/）
```

详见 [annual-lottery/README.md](annual-lottery/README.md)。

### 运行 Web 原型

```bash
cd prototype
python -m http.server 8080
# 浏览器访问 http://localhost:8080/
```

入口：`#/` 大屏、`#/control` 控制台、`#/admin` 管理后台。详见 [prototype/README.md](prototype/README.md)。

## 数据位置

桌面版数据保存在 `%APPDATA%\AnnualLottery\`：`state.json`（当前完整状态）与 `backups/`（自动备份，最多 20 份）；可用环境变量 `LOTTERY_DATA_DIR` 覆盖。全部数据只存本机，不联网、不上传。

## 第三方组件与许可

- [SheetJS](https://sheetjs.com/)（`renderer/vendor/xlsx.full.min.js`）— Apache-2.0
- [rcedit](https://github.com/electron/rcedit)（`build/rcedit-x64.exe`）— MIT
- [Electron](https://www.electronjs.org/) / [electron-builder](https://www.electron.build/) — MIT

## License

[MIT + No Capture License (MITNC-1.1)](LICENSE) © 2026 ziyang89

`NC` 指 **No Capture**（而非 NonCommercial）：授予 MIT 式的使用、复制、修改、合并、发布、分发、再许可与出售权利，个人与商业使用均可；同时保留全部文本与数据挖掘权利，排除存在「非对称研究限制」或「非对称 VIP 门槛」行为的 AI 实验室受控集团（`SPDX-License-Identifier: LicenseRef-MITNC-1.1`，非 OSI 开源许可）。协议原文与说明见 [the-shop/mitnc](https://github.com/the-shop/mitnc)。
