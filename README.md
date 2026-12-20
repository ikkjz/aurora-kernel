简体中文 | [English](README.en.md)

# Aurora Browser & Kernel

Aurora 是一个面向学习、实验与工程验证的浏览器项目：既包含可运行的原生浏览器外壳，也包含一套从 HTML 解析、CSS 级联、盒树构建、布局到 Canvas 绘制的自研渲染内核。

它不是对系统浏览器 API 的简单封装，也不是要替代 Chromium。项目的目标是把浏览器内部那些通常看不见的步骤拆开，让每一条规则、每一个盒子和每一次绘制都能被阅读、测量和验证。

> 当前包含 JavaScript 主实现、渐进迁移中的 C++/WebAssembly 计算内核，以及 macOS、iOS、Windows 原生外壳。代码注释以中文为主，欢迎共建。

## 核心能力

- **完整渲染流水线**：HTML → DOM → CSS 规则 → 选择器匹配 → 样式级联与继承 → 盒树 → 布局 → Canvas 2D 绘制。
- **布局能力**：块级、行内、行内块、浮动与清除、Flex、Grid、表格、绝对/固定定位、滚动容器。
- **样式能力**：`!important`、内联样式、继承、CSS 变量、媒体查询、`calc()/min()/max()/clamp()`、`::before/::after`、`@font-face`、渐变、阴影、圆角与裁剪。
- **站点脚本沙箱**：页面脚本在隐藏 iframe 中执行；DOM 稳定后序列化回内核，再重新解析和渲染。
- **AI 助手与界面翻译**：支持多家内置/自定义 AI 服务商、页面上下文聊天与多语言识别；翻译可分块处理、选择目标语言、双语对照并还原原文。
- **用户脚本插件**：设置中安装 Tampermonkey 风格的 `@match` / `@include` 用户脚本，提供 `GM_*` 与 `browser.storage` / `browser.tabs` 子集；脚本在自研内核的页面脚本环境中运行。
- **渐进首屏**：先绘制静态 HTML，再等待脚本结果，减少首屏等待。
- **C++/WASM 渐进迁移**：CSS 解析、媒体查询、选择器、部分样式级联、布局与 Display List 等计算可下推到 WASM；能力缺失或校验失败时自动回退 JavaScript。
- **原生网络桥**：通过原生网络层代理自研内核的 HTML、字体与资源请求，并为不同平台提供统一的资源桥接。
- **可观测与可自检**：内置 DOM、样式、日志、节点/盒/规则计数，以及样式、布局、绘制耗时统计。

## 多标签与内存管理

macOS 外壳采用“共享 `WKProcessPool` + 多标签视图 + 后台休眠”的策略，避免每个标签无限持有独立网页资源。

- 所有标签共享同一个 WebKit 进程池。
- 默认最多保留 **7 个存活页面**：当前页加最近使用的 6 个后台页。
- 超出上限后按 LRU 休眠最久未使用的后台标签。
- 系统发出内存 warning/critical 时，进一步收缩到仅保留当前页。
- 休眠前保存 URL、滚动位置、可恢复的导航历史和小尺寸缩略图，然后真正销毁 `WKWebView`。
- 切回休眠标签时重新创建视图、加载地址并恢复滚动位置。
- 正在加载或下载的页面会暂缓休眠，避免破坏导航和下载任务。
- 尚未销毁的自研内核后台页也会进入低占用状态：释放全尺寸 Canvas、图片、布局结果和 Display List 缓存，激活时重新计算。

### 50 标签实测

测试页面：`aurora://kernel?page=lab`；测试方式：逐页打开 50 个标签，稳定后唤醒最早标签。

| 阶段 | 存活页面 | 休眠页面 | 观察内存 |
| --- | ---: | ---: | ---: |
| 创建完成 | 7 | 43 | 约 661 MB |
| 稳定后 | 7 | 43 | 约 594 MB |
| 唤醒最早标签后 | 7 | 43 | 约 595 MB |

内存数据采用“主进程 `phys_footprint` + WebKit 辅助进程 RSS”的自检观察口径，用于同机方案对比，不等同于统一口径的正式性能认证。真实网站的内存仍会随 DOM、图片、脚本和站点行为变化。

## 架构

```text
index.html + css/app.css       Web 外壳 UI：起始页、工具、开发者面板
js/app.js                      外壳逻辑、导航、设置与面板
js/engine.js                   引擎门面：加载流水线、历史、交互、后台低占用
js/html-parser.js              HTML 解析与 DOM 构建
js/css-parser.js               CSS 规则、声明与单位解析
js/selectors.js                选择器解析与匹配
js/style.js                    样式级联、继承、简写与变量
js/layout.js                   盒树与块/行内/Flex/Grid/表格/定位布局
js/paint.js                    Canvas 绘制与 Display List 执行
js/kernel.js                   JavaScript ↔ WASM ABI 桥接、校验与回退
js/ai.js                       AI 服务商配置、面板聊天、语言识别与页面翻译
js/userscripts.js              用户脚本解析、URL 匹配、持久化与沙箱注入
kernel/include/                C++ 内核数据结构与 ABI 契约
kernel/src/                    C++ CSS、选择器、布局、Display List 实现
kernel/build-wasm.sh           Zig/emsdk → 纯 WebAssembly 构建
macapp/                        Cocoa + WKWebView 原生浏览器、多标签休眠
iosapp/                        UIKit + WKWebView 外壳与包内资源加载
winapp/                        WPF + WebView2 外壳、多标签与下载
.github/workflows/             Windows EXE 与 macOS DMG 安装包构建
```

### 用户脚本（Tampermonkey 风格）

设置中的「用户脚本」可以安装、编辑、停用和删除带 `==UserScript==` 元数据头的脚本。当前支持 `@match`、`@include`、`@exclude`、`@exclude-match`、`@run-at`、`@grant`，以及以下页面 API：

- `GM_getValue` / `GM_setValue` / `GM_deleteValue` / `GM_listValues`，Promise 版 `GM.getValue` 等。
- `GM_addStyle`、`GM_notification`、`GM_setClipboard`、`GM_openInTab`、`GM_xmlhttpRequest`。
- `browser.storage.local`（`get` / `set` / `remove` / `clear`）、`browser.tabs.query` / `browser.tabs.create`，并提供 `AuroraBrowser` 和 `chrome` 别名。

脚本在自研内核的 srcdoc 脚本沙箱里执行，每次页面加载重新运行；GM 数据保存在本机应用存储中并按脚本隔离。当前仅覆盖自研内核的 HTTP(S) 页面，尚未接入系统 WebView 普通网页；`@require`、`@resource` 暂不支持。

### 页面加载流程

1. 原生外壳或页面桥获取 HTML。
2. 自研内核先解析静态 HTML，完成第一版样式、布局和绘制。
3. 如果页面包含需要执行的脚本，则在沙箱中运行并等待 DOM 稳定。
4. 序列化脚本执行后的 DOM，再由内核完成最终渲染。
5. 图片、字体和外链样式异步就绪后合并刷新，避免重复整页重排。

### JavaScript 与 C++/WASM 的关系

项目采用渐进迁移，而不是一次性重写：JavaScript 始终是完整可运行的基线，C++/WASM 按模块接管适合下推的计算。WASM 加载失败、ABI 不匹配、导出缺失或某类布局尚不支持时，会回退到 JavaScript，不输出半成品结果。

WASM 使用线性内存和扁平二进制契约传递数据，避免跨边界的大量对象复制；构建产物不依赖 WASI，也不需要 JavaScript 胶水运行时。

## 构建与运行

### macOS

要求：macOS 11+、Xcode Command Line Tools。

```bash
./macapp/build.sh
open dist/Aurora.app
```

构建脚本会优先尝试 Zig，其次尝试 emsdk 来生成 `assets/kernel.wasm`。如果两者都不存在，会跳过 WASM 构建，应用仍可使用 JavaScript 内核运行。

### Windows 安装包（推荐）

在 [Releases](https://github.com/ikkjz/aurora-kernel/releases) 下载 `Aurora-Setup-x.y.z-x64.exe`，运行后按向导安装到 `%LOCALAPPDATA%\Programs\Aurora`（无需管理员权限）。安装器创建开始菜单项，可选桌面快捷方式；可在“设置 → 应用 → 已安装的应用”中卸载 Aurora。

需要 **Microsoft Edge WebView2 Runtime**。安装器检测缺失时会运行随包的 `MicrosoftEdgeWebview2Setup.exe`；若自动安装失败，请从 [微软官方页面](https://developer.microsoft.com/edge/webview2/) 安装。Windows 正式分发格式为 Inno Setup EXE，不提供便携 ZIP 或 `SHA256SUMS`。

macOS 安装包为 DMG：CI 构建 `Aurora.app` 后生成 `Aurora-macos.dmg`。安装包与更新说明均以 [Releases](https://github.com/ikkjz/aurora-kernel/releases) 页面为准。

### Windows 从源码运行

要求：Windows 10/11 x64、.NET 8 SDK、Microsoft Edge WebView2 Runtime。

```powershell
dotnet publish winapp/Aurora.Windows.csproj -c Release -r win-x64 --self-contained true -o dist/windows-x64
.\dist\windows-x64\Aurora.exe
```

推送到 `main` 会触发 **Build Installers**：Windows Runner 执行 JavaScript 语法检查、.NET 单测并构建 Inno Setup 安装包，macOS Runner 构建 DMG；两者都会作为 Actions Artifacts 上传。也可以在 Actions 页面手动运行。

### iOS

```bash
./iosapp/build.sh simulator   # 模拟器构建验证
./iosapp/build.sh             # 生成未签名 IPA，侧载前仍需重签
```

iOS 当前主要用于外壳与内核链路验证；本轮多标签休眠和内存压力策略首先落地在 macOS。

## 自检与性能探针

### 单页面自检

```bash
AURORA_SELFTEST=1 \
AURORA_SELFTEST_URL=https://example.com \
AURORA_SELFTEST_SELF_ENGINE=1 \
AURORA_SELFTEST_WAIT=30 \
./dist/Aurora.app/Contents/MacOS/Aurora
```

可通过 `AURORA_PROBE=/tmp/probe.js` 注入统计脚本，通过 `AURORA_SNAPSHOT=/tmp/shot.png` 保存截图。内核页就绪轮询默认间隔 1000ms；需要调整时可设置 `AURORA_SELFTEST_POLL_MS`，过低的高频轮询可能干扰沙箱 iframe 导航。

```js
(function () {
  var e = AuroraApp.engine, s = e.getStats();
  return 'load=' + s.load + ' firstPaint=' + s.firstPaint +
    ' style=' + s.style + ' layout=' + s.layout + ' paint=' + s.paint;
})()
```

### 50 标签内存压力自检

```bash
AURORA_SELFTEST=1 \
AURORA_MEMORY_STRESS=50 \
AURORA_SELFTEST_WAIT=8 \
./dist/Aurora.app/Contents/MacOS/Aurora
```

自检会逐页创建标签、报告存活/休眠数量、记录内存，并在结束时唤醒最早标签。可通过 `AURORA_MEMORY_URL` 更换压力页面。

### M5 兼容与质量自检

M5 的四项指标各有独立入口，产物写入 `test-results/`，汇总见 [M5-REPORT.md](M5-REPORT.md)。2026-12-04 实测：WPT 43/63、P0 18/20、全量 74/100、崩溃恢复 10/10、50 标签峰值 536.7 MB；WPT P0 模块 37/57 未达 70%。WPT 与站点矩阵支持 `--resume` 分批续跑，站点矩阵另支持 `--start`。

```bash
# WPT 静态 reftest 子集（本地夹具 + wpt.live 上游用例）
python3 tools/wpt-run.py --app dist/Aurora.app \
  --manifest tests/wpt/manifest.json \
  --manifest tests/wpt/manifest.wpt.json \
  --out test-results/wpt --keep

# 站点矩阵：P0 20 个 + 全量 100 个
python3 tools/site-matrix.py --app dist/Aurora.app --tier both --out test-results/sites

# 崩溃恢复、熔断与标签级隔离（shared / per-tab 两种进程模式）
python3 tools/m5-mac-test.py --app dist/Aurora.app \
  --isolation shared,per-tab --out test-results/m5

# 50 标签内存基线
python3 tools/m5-memory.py --app dist/Aurora.app --tabs 50 --out test-results/memory

# 聚合为 M5-REPORT.md
node tools/m5-report.mjs
```

进程隔离默认沿用 1.3.0 的共享进程池。需要验证单标签故障不影响其他标签时：

```bash
AURORA_PROCESS_ISOLATION=per-tab ./dist/Aurora.app/Contents/MacOS/Aurora
```

`per-tab` 模式为每个标签分配独立 `WKProcessPool` 与非持久化数据存储，代价是内存上升，因此不设为默认。页面渲染进程被终止时，外壳会保存地址与滚动位置并重建宿主；同一标签在 60 秒内连续崩溃 3 次即停止自动恢复，改为静态崩溃页。

### 内存策略调试开关

```bash
# 修改稳定存活页面上限，默认 7
AURORA_LIVE_TABS=7 ./dist/Aurora.app/Contents/MacOS/Aurora

# 自检时关闭休眠，用于基线对比
AURORA_HIBERNATION=0 AURORA_SELFTEST=1 AURORA_MEMORY_STRESS=50 \
./dist/Aurora.app/Contents/MacOS/Aurora

# 输出导航和桥接调试日志
AURORA_DEBUG=1 ./dist/Aurora.app/Contents/MacOS/Aurora
```

## 已知限制

- 自研内核尚未覆盖全部现代 Web 标准，不能把它当作 Chromium 级兼容性的生产浏览器内核。
- 用户脚本目前只在自研内核的 HTTP(S) 页面运行，尚未注入系统 WebView 网页；不支持 `@require`、`@resource`。脚本与页面共享脚本环境，请只安装来源可信的代码。
- AI 翻译与聊天由用户配置的第三方服务商完成，需要 API Key 与服务商网络可达；译文质量、限流与隐私条款取决于所选服务商。
- 真实网页的系统渲染路径仍受 WebKit/WebView2 管理，网页进程的最终内存由系统调度。
- 休眠唤醒属于重新加载：会恢复地址、滚动和可恢复历史，但不会保留完整 DOM、表单输入、WASM 实例或页面脚本堆。
- 沙箱存储不等同于真实 HTTP Cookie，不能读取用户已有网站的登录态。
- 50 标签数据来自本机固定演示页，不代表所有重型网站都能保持同样数值。
- 天气定位会向第三方 IP 服务发送请求，结果仅为出口 IP 的大致位置；国内网络下可能失败并回退北京。
- macOS、iOS、Windows 的平台能力、菜单细节和下载行为仍存在差异。

## 参与共建

- Issue 建议包含：现象、复现网址、截图，以及 `getStats()` 输出。
- PR 前请运行相关自检，确认渲染盒数、节点数和真实网页导航没有回归。
- 代码注释使用中文；不要添加站点特判，优先在内核层解决问题。
- 优先方向：增量样式与布局、更完整的 CSS 支持、跨平台统一休眠策略、更多真实站点兼容测试。

路线图：[#1](https://github.com/ikkjz/aurora-kernel/issues/1) · 新手任务：[#2](https://github.com/ikkjz/aurora-kernel/issues/2)

## 许可证

[GPL-3.0](LICENSE)

## 贡献者

<a href="https://github.com/ikkjz/aurora-kernel/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=ikkjz/aurora-kernel&max=999" alt="Contributors" />
</a>
