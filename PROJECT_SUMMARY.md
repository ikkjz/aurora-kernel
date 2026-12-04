# Project Summary: Aurora Browser & Kernel

> Source-inspection snapshot: November 29, 2026. This document describes the working tree, including existing uncommitted changes. The inspection did not modify application code, build applications, or run tests. Recorded benchmark results in other documents were not independently rerun.

## 1. Overview

**Aurora is a cross-platform experimental browser with its own HTML/CSS rendering engine.** It combines native browser applications for **macOS, iOS, and Windows** with a shared **JavaScript renderer** and an optional **C++/WebAssembly computation layer**.

Its main purpose is to make browser internals understandable and testable: parsing HTML, matching CSS selectors, computing styles, building layout boxes, and painting the result.

At the time of inspection, the repository contained **92 tracked files and approximately 31,000 lines of text**, excluding binary assets and this newly added summary.

## 2. What the Application Does

The most important distinction is that Aurora has **two rendering paths**.

### A. Normal Web Browsing

Ordinary websites are rendered by the platform's existing browser engine:

| Platform | Native application framework | Web engine |
|---|---|---|
| macOS | Swift + AppKit/Cocoa | WebKit through `WKWebView` |
| iOS | Swift + UIKit | WebKit through `WKWebView` |
| Windows | C# + .NET 8 WPF | Microsoft Edge WebView2 |

This path provides normal website JavaScript, cookies, media, and browser compatibility.

### B. Aurora's Experimental Rendering Engine

Aurora also implements this pipeline itself:

```text
HTML source
    ↓
Custom HTML parser and DOM-like tree
    ↓
CSS parsing and selector matching
    ↓
Cascade, inheritance, and computed styles
    ↓
Layout box tree
    ↓
Block / inline / Flex / Grid / table layout
    ↓
Canvas 2D painting
```

The custom engine still **runs inside a system WebView or browser**. It is not yet a completely independent replacement for WebKit or Chromium.

For websites requiring scripts, the host browser executes those scripts in a hidden iframe. Aurora then serializes the resulting DOM and renders that snapshot through its own pipeline. It does **not** provide its own JavaScript engine or continuously synchronize website script interactions with its painted page.

The central loading implementation is in `js/engine.js:386`; normal style and layout execution is visible at `js/engine.js:1461`. Line references in this document refer to the inspected working tree and may change as the project evolves.

## 3. Main Features

### Browser Interface

Depending on the platform, the application includes:

- Tabs, an address/search bar, navigation, and loading progress.
- A customizable start page.
- Shortcuts, bookmarks, recent visits, and automatically saved notes.
- Weather and location lookup.
- Native downloads.
- Session restoration on desktop platforms.
- Light/dark theme support, particularly on Windows.
- Third-party page translation on macOS and iOS.
- Custom-engine demonstration pages and developer panels.

**The "AI chat" panel is a local demonstration, not a connected model service.** Its replies are generated from a fixed local template in `js/app.js:1372`.

### Custom Rendering Features

The renderer implements a useful but incomplete subset of web standards:

- HTML parsing and character entities.
- CSS selectors, specificity, `!important`, inheritance, and variables.
- Common CSS units and mathematical functions.
- Media queries and external stylesheets.
- Fonts and images.
- Block, inline, inline-block, floating, Flex, Grid, and table layouts.
- Positioned elements and scroll containers.
- Pseudo-elements and simplified Shadow DOM flattening.
- Backgrounds, borders, gradients, shadows, clipping, and some inline SVG.
- Basic input interactions, hover/focus states, and selected CSS transitions.
- DOM/style inspection and timing statistics.

These are experimental implementations, not claims of complete standards compliance.

## 4. File-by-File Guide

### Root Files and Shared Interface

| File | Purpose |
|---|---|
| `README.md` | Chinese project overview, architecture, build instructions, memory policy, and limitations. |
| `README.en.md` | English version of the project documentation. |
| `CHANGELOG.md` | Release notes and release-version source; its latest entry at inspection is **1.3.0**, dated November 29, 2026. |
| `LICENSE` | GNU GPL v3 license text for the project. |
| `.gitignore` | Excludes build output, generated WASM, dependencies, editor files, logs, and generated installer files. |
| `index.html` | Shared web interface: browser-style controls, start page, Canvas container, developer panels, and script loading order. |
| `css/app.css` | Styling for the shared interface, start-page cards, tabs, popovers, developer panels, dark theme, and fallback banner. |
| `assets/aurora-logo.png` | Shared application/start-page logo. |

The shared web interface uses **plain JavaScript and CSS**, rather than React, Vue, or a frontend bundler. Modules load as regular scripts and expose APIs through globals such as `Aurora`, `AuroraKernel`, and `AuroraApp`.

The script dependency order is defined in `index.html:161`.

### JavaScript Application and Rendering Engine: `js/`

| File | Responsibility |
|---|---|
| `js/app.js` | Application UI and state: tabs, navigation, start page, bookmarks, shortcuts, notes, settings, weather, notifications, popovers, developer panels, and native-shell delegation. |
| `js/engine.js` | Coordinates loading, script execution, parsing, styles, layout, painting, history, resources, scrolling, hit testing, input, transitions, statistics, and background resource release. |
| `js/entities.js` | Decodes named and numeric HTML character references such as `&amp;` and `&#...;`. |
| `js/html-parser.js` | Tokenizes HTML and constructs Aurora's own document tree, including basic malformed-markup recovery, serialization, and simplified declarative Shadow DOM/slot expansion. |
| `js/css-parser.js` | Parses CSS rules and declarations, nested media rules, and font-face declarations; evaluates media queries and optionally delegates work to WASM. |
| `js/selectors.js` | Parses and matches selectors, combinators, attributes, structural/state pseudo-classes, and logical selectors such as `:not()`, `:is()`, and `:has()`. |
| `js/style.js` | Computes styles: browser defaults, rule indexing, cascade, specificity, inheritance, variables, shorthands, colors, lengths, pseudo-elements, and transition definitions. |
| `js/layout.js` | Builds the rich box tree and calculates geometry for block, inline, Flex, Grid, table, image, control, and positioned content; also implements hit testing. |
| `js/paint.js` | Paints boxes, text, images, basic SVG, controls, backgrounds, borders, scrollbars, and inspection highlights onto Canvas; also executes optional WASM-generated display lists. |
| `js/kernel.js` | Loads WASM, checks ABI compatibility, serializes JS data into linear memory, calls exported C++ functions, decodes output, and provides fallback-aware APIs. |
| `js/perf.js` | Adaptive painting-quality controller with high/balanced/low tiers; adjusts resolution, progressive painting budgets, effects, and frame-rate targets under pressure. |
| `js/samples.js` | Six built-in pages: start, typography, Flex, forms, tables, and a feature laboratory. |

#### Page-Loading Sequence

`js/engine.js` generally:

1. Fetches HTML, using a native bridge where available.
2. Prefetches stylesheets.
3. Parses and paints static content first.
4. Runs website scripts in a hidden iframe if necessary.
5. Serializes the resulting DOM.
6. Re-parses and renders that HTML with Aurora.
7. Loads images/fonts and schedules coalesced updates.

The developer panels inspect **Aurora's own document, computed styles, and layout**, not simply the system browser's DOM inspector.

#### External Services

The shared UI contacts external services for:

- Notifications, services, and widgets from `fw.iikjz.com`.
- Weather/geocoding from Open-Meteo.
- Approximate location through IP-location providers.
- Search engines and website favicons.

Thus, the start page is not entirely offline.

### C++ / WebAssembly Kernel: `kernel/`

This layer is an **incremental migration of selected computations**, not a finished standalone browser engine.

#### Core ABI and Parsing

| Files | Responsibility |
|---|---|
| `kernel/include/aurora_kernel.h` | Core ABI version, flat node/box/display-operation records, and public entry points. |
| `kernel/src/kernel.cpp` | ABI version and structure-size checks; retains the original unfinished layout entry point. |
| `kernel/include/aurora_css.h` + `kernel/src/css.cpp` | CSS rule/declaration parsing and binary output format. |
| `kernel/include/aurora_media.h` + `kernel/src/media.cpp` | Media-query evaluation using viewport dimensions and modeled environment features. |
| `kernel/include/aurora_selector.h` + `kernel/src/selector.cpp` | Selector parsing, specificity, combinators, attributes, and pseudo-class records. |
| `kernel/include/aurora_selector_match.h` + `kernel/src/selector_match.cpp` | Matches serialized selectors against a flattened DOM snapshot. |
| `kernel/include/aurora_style.h` + `kernel/src/style.cpp` | Optional candidate-rule matching and declaration collection for style computation. |

#### Layout and Painting

| File | Responsibility |
|---|---|
| `kernel/include/aurora_layout_tree.h` | Box-tree and block-layout snapshot format. |
| `kernel/include/aurora_layout_flex.h` | Flex layout metadata and API. |
| `kernel/include/aurora_layout_inline.h` | Inline items, measured text data, line/fragment output, and inline-layout API. |
| `kernel/include/aurora_layout_inline_core.h` | Internal interface for sharing inline layout with whole-tree layout. |
| `kernel/include/aurora_layout_full.h` | Integrated block/Flex/inline/table layout contract. |
| `kernel/include/aurora_paint.h` | Paint metadata and the simple-operation versus JS-callback contract. |
| `kernel/src/layout_inline.cpp` | Line fitting, wrapping, alignment, fragment placement, and ellipsis using JS-supplied text measurements. |
| `kernel/src/layout_tree.cpp` | Shared implementation of box construction, block/Flex/table/integrated layout, and display-list generation. |
| `kernel/build-wasm.sh` | Builds `assets/kernel.wasm` using Zig first, then an emsdk toolchain; skips when neither is available. |

#### What Is Enabled by Default?

- CSS parsing, media evaluation, and selector work can opportunistically use WASM.
- **Normal layout still uses JavaScript.**
- C++ style collection and display-list painting are optional and **disabled by default**.
- Canvas drawing and font measurement remain on the JavaScript/browser side.
- Unsupported cases fall back to JavaScript.

The original `aurora_layout_ready()` still returns false, even though newer layout APIs have substantial implementations. See `kernel/src/kernel.cpp:24` and the feature checks in `js/kernel.js:821`.

Consequently, an engine status of `js-fallback` does not necessarily mean that *no* WASM-assisted parsing is occurring. Per-feature readiness also does not mean a feature is enabled by default.

The ABI exchanges flat records and offsets through linear memory. The generated module does not require WASI or Emscripten-generated JavaScript glue. The optional display list still relies on JS rich boxes and Canvas painting; it is not a standalone rasterizer.

### macOS Application: `macapp/`

This is the most developed native shell, including the project's tab-hibernation system.

| File | Responsibility |
|---|---|
| `macapp/main.swift` | Application entry, lifecycle, main window, native menus, and keyboard shortcuts. |
| `macapp/BrowserWindowController.swift` | Window-level coordination: native controls, tab management, navigation, translation/download actions, session saving, memory policy, and bridge messages. |
| `macapp/BrowserTab.swift` | Per-tab state, WebView ownership, navigation/UI delegates, progress observation, translation state, downloads, hibernation, and restoration. |
| `macapp/WebViewFactory.swift` | Shared WebKit process pool/data store, configuration for start/kernel/web tabs, native network/font bridges, and injected scripts. |
| `macapp/AuroraSchemeHandler.swift` | Serves bundled HTML/CSS/JS/WASM/font resources through `aurora://` URLs. |
| `macapp/TabStripView.swift` | Native tab-strip controls and tab selection/close/new-tab actions. |
| `macapp/OmniboxField.swift` | Address-field behavior: focus/select-all, submission, and cancellation. |
| `macapp/DownloadManager.swift` | WebKit downloads, destination selection under Downloads, collision-safe filenames, and completion/failure notifications. |
| `macapp/SessionStore.swift` | Persists tab URLs, active tab, and window frame through UserDefaults. |
| `macapp/SelfTest.swift` | Environment-driven integration probes, JavaScript inspection, screenshots, real-page checks, and multi-tab memory stress logging. |
| `macapp/batchtest.py` | Runs the built application against a list of sites and collects logs, screenshots, and CSV results. |
| `macapp/sites.txt` | A 100-site test-input list, not a list of sites proven compatible. |
| `macapp/build.sh` | Compiles Swift sources, bundles shared web assets, attempts WASM compilation, and performs ad-hoc signing. |
| `macapp/Info.plist` | Application identity, version/platform metadata, icons, and network settings. |
| `macapp/Aurora.icns` | macOS application icon. |

#### Tab Memory Management

The default policy targets **seven live WebViews**, keeping the active page and recently used background pages.

Older eligible tabs are hibernated by saving URL-level navigation information and scrolling, attempting a small screenshot, then destroying their WebViews. Activating them recreates and reloads the page.

Important qualifications:

- Loading pages and downloads can delay hibernation, so seven is a target rather than an unconditional instantaneous limit.
- Memory-pressure handling attempts a more aggressive reduction.
- Reloading does not preserve live DOM, form state, JavaScript heaps, or WASM instances.
- Thumbnail capture exists, but the current tab UI does not display those thumbnails.
- Shared `WKProcessPool` does not mean every tab runs in one WebContent process.

The policy is implemented in `macapp/BrowserWindowController.swift:654`; custom-engine background resource release is in `js/engine.js:332`.

### iOS Application: `iosapp/`

| File | Responsibility |
|---|---|
| `iosapp/main.swift` | `UIApplicationMain` entry point. |
| `iosapp/AppDelegate.swift` | Creates the application window and root browser controller. |
| `iosapp/BrowserViewController.swift` | Native URL/navigation UI, tabs, WebViews, translation actions, dialogs, downloads, and external-link handling. |
| `iosapp/WebKitConfig.swift` | Tab/translation models, bundled start-page detection, user-agent settings, and start-page bridge scripts. |
| `iosapp/Info.plist` | iPhone/iPad support, minimum OS, orientations, icons, and network configuration. |
| `iosapp/build.sh` | Builds the app for device or simulator, copies web assets, generates icons, and creates an unsigned/re-signable IPA. |

The iOS shell is simpler than macOS:

- No equivalent native tab hibernation or desktop session-restoration implementation.
- No matching native network bridge for the new macOS real-URL custom-engine workflow.
- The simulator build currently targets x86-64.
- Translation uses a third-party page-translation service, not local translation.

### Windows Application: `winapp/`

| File | Responsibility |
|---|---|
| `winapp/Aurora.Windows.csproj` | .NET 8 WPF application definition, WebView2/encoding dependencies, icon, and shared-asset copying. |
| `winapp/App.xaml` | Application startup and shared UI resources. |
| `winapp/App.xaml.cs` | Registers additional encodings and initializes theme preference. |
| `winapp/MainWindow.xaml` | Native window layout, tabs, address suggestions, toolbar, menus, content host, progress, and notifications. |
| `winapp/MainWindow.xaml.cs` | WebView2 environment, tabs, navigation, sessions, history suggestions, window placement, theme, and system-metric updates. |
| `winapp/BrowserTab.cs` | Per-tab WebView2 lifecycle, navigation, resources, bridge messages, downloads, favicon, permissions, find/zoom, and disposal. |
| `winapp/Scripts.cs` | Injected shell/fetch/font/DOM-serialization/theme/kernel scripts. |
| `winapp/UrlResolver.cs` | Distinguishes URLs from search text, classifies page types, and maps internal URLs to local web assets. |
| `winapp/DownloadManager.cs` | Download paths, filename sanitization/collision handling, and explicit HTTP downloads. |
| `winapp/SessionStore.cs` | Saves/restores tab URLs, active index, window bounds, maximized state, and theme in JSON. |
| `winapp/HistoryStore.cs` | Persistent visit history, visit counts, address suggestions, and recent-site data. |
| `winapp/WindowPlacement.cs` | Pure window-geometry logic for initial sizing, migration, monitor placement, and bounds correction. |
| `winapp/ThemeManager.cs` | Light/dark native resource palettes and system-theme detection. |
| `winapp/SystemMetrics.cs` | Samples system-wide CPU utilization and available physical memory for adaptive behavior. |
| `winapp/InputDialog.cs` | Small native text-entry dialog, used for find operations. |
| `winapp/RelayCommand.cs` | Lightweight WPF command adapter. |
| `winapp/Assets/Aurora.ico` | Windows application icon. |

Windows serves bundled web content through a virtual host such as `https://aurora.local`.

It does **not** currently have macOS-equivalent tab hibernation or the new real-URL custom-engine/fallback bridge workflow. Its 50-tab session-restoration limit is not a runtime live-tab memory limit.

### Windows Unit Tests: `winapp.tests/`

| File | Purpose |
|---|---|
| `winapp.tests/Aurora.Windows.Tests.csproj` | xUnit test project linking the platform-independent window-placement logic. |
| `winapp.tests/WindowPlacementTests.cs` | Tests initial sizing, older sessions, invalid/off-screen bounds, monitor placement, and clamping. |

These tests cover window geometry, not the entire browser, rendering engine, networking, or hibernation system.

### Development Tools: `tools/`

| File | Purpose |
|---|---|
| `tools/package.json` | Private Node tooling dependencies, including `puppeteer-core` and `yaml`; no npm scripts are defined. |
| `tools/web-test.mjs` | Puppeteer regression checks for UI persistence, favicons, progressive painting, hidden-tab behavior, adaptive quality, scrolling, and mocked weather/location. |
| `tools/bench.mjs` | Captures engine timings, scroll/frame measurements, long tasks, and optional browser heap data into a benchmark report. |
| `tools/check-iss.mjs` | Statically validates installer configuration and the bundled Simplified Chinese translation. |
| `tools/changelog.mjs` | Extracts the latest release version or release notes from `CHANGELOG.md`. |

The Puppeteer tools require an existing Chromium installation and a running local web server. They are not automatically run by the current packaging workflow. `web-test.mjs` uses `127.0.0.1:8099` and a fixed Linux output directory; `bench.mjs` supports base-URL, output-directory, and browser-path overrides.

### Installers and CI

| File | Purpose |
|---|---|
| `installer/Aurora.iss` | Current Inno Setup installer definition: per-user installation, shortcuts, uninstall support, and intended WebView2 prerequisite handling. |
| `installer/build-setup.ps1` | Alternative older installer builder using PowerShell and `ps2exe`, embedding a prebuilt portable ZIP. |
| `installer/Aurora-Setup.template.ps1` | WinForms installer template with runtime download selection, progress, extraction, shortcuts, and launch logic. |
| `installer/languages/ChineseSimplified.isl` | Bundled Simplified Chinese Inno Setup localization. |
| `installer/languages/LICENSE-ChineseSimplified.txt` | Separate MIT license for that translation. |
| `.github/workflows/build-installers.yml` | Builds Windows installer and macOS DMG artifacts on pushes to `main` or manual invocation. |

The workflow:

- Checks JavaScript syntax.
- Runs Windows window-placement tests.
- Publishes the self-contained Windows application.
- Builds the Inno Setup installer.
- Builds the macOS application and DMG.
- Uploads build artifacts.

It does **not** implement iOS CI, comprehensive browser integration testing, macOS notarization, or automatic GitHub Release publication.

The older PowerShell/`ps2exe` installer is a separate path, not part of the current Inno Setup CI sequence. Its elevation, install-path, and runtime-download assumptions differ.

### Local Plans and Generated Files

The folder also contains ignored development material.

#### `.trae/documents/`

- `aurora-real-browser-plan.md`: native-shell architecture plan.
- `aurora-cpp-kernel-plan.md`: staged C++/WASM migration roadmap.
- `aurora-p3-display-list_plan.md`: display-list implementation plan and recorded results.
- `aurora-p4-style-plan.md`: optional C++ style-collection work.
- `aurora-web-translation-plan.md`: page-translation design.

#### `.trae/specs/m1-self-render-real-web/`

- `spec.md`: requirements for opening real websites with the custom engine.
- `tasks.md`: implementation tasks and recorded test evidence.
- `review.md`: historical review of that work.

These documents mix plans, historical observations, and completed work; **the current code is the better source for actual behavior**.

#### Generated/Output Material

- `assets/kernel.wasm`: locally generated WASM binary, ignored by Git.
- `dist/`: compiled macOS/iOS apps, DMGs, IPA, and bundled copies of shared assets.
- `.trae-html-share-packages/index.html.zip`: exported web package.
- `.screenshots/`: local screenshot-output directory.
- `.DS_Store`: operating-system metadata.
- `.git/`: repository history and metadata.

Generated bundles may reflect older builds rather than the current source. Binary resources and archives are identified by role, not analyzed as source code.

## 5. Existing Uncommitted Changes

At inspection, there were **eight modified files**, totaling **516 additions and 18 deletions**. These changes already existed before the summary task.

They implement a macOS-first workflow for trying real websites through Aurora's renderer:

| Modified file | Change |
|---|---|
| `css/app.css` | Adds the custom-engine fallback banner styling. |
| `js/app.js` | Reads a real target URL from the internal page URL, starts custom navigation, detects blank/unsupported content, displays fallback controls, and synchronizes the displayed URL. |
| `js/engine.js` | Routes ordinary links through Aurora while delegating new-tab, download, and external-protocol links to the native shell. |
| `macapp/BrowserTab.swift` | Tracks the real URL displayed by a custom-engine tab and supports switching its backend. |
| `macapp/BrowserWindowController.swift` | Adds the custom-engine opening action and handles URL synchronization, fallback, and external-link messages. |
| `macapp/WebViewFactory.swift` | Exposes the necessary shell bridge methods to kernel pages. |
| `macapp/SelfTest.swift` | Adds probes for custom-engine real URLs, backend switching, and link routing. |
| `macapp/main.swift` | Adds the **Command+Option+K** menu action. |

The intended experience is:

```text
Open a normal website
    ↓
Choose "open with self-developed engine"
    ↓
A new Aurora kernel tab loads and paints that website
    ↓
If content is incomplete, show a warning
    ↓
User can switch that tab back to normal WebKit rendering
```

Fallback is **user-triggered**, not a guarantee that every rendering error automatically recovers. The custom-engine history and native WebView history remain separate. URL synchronization updates the displayed target, but native session restoration still relies on the underlying internal URL; it should not be described as complete, unified restoration of the latest custom-engine navigation state.

## 6. Build and Validation Entry Points

The following commands describe the project's entry points. They were not executed during the summary task.

### macOS

```bash
./macapp/build.sh
open dist/Aurora.app
```

### Windows

```powershell
dotnet publish winapp/Aurora.Windows.csproj -c Release -r win-x64 --self-contained true -o dist/windows-x64
```

### iOS Simulator

```bash
./iosapp/build.sh simulator
```

### WASM Only

```bash
./kernel/build-wasm.sh
```

### Windows Unit Tests

```bash
dotnet test winapp.tests/Aurora.Windows.Tests.csproj
```

### Metadata, Installer Checks, Web Tests, and Benchmarks

```bash
node tools/changelog.mjs version
node tools/changelog.mjs notes
node tools/check-iss.mjs
node tools/web-test.mjs
node tools/bench.mjs
```

The browser test/benchmark commands require the local server and external browser prerequisites described above.

For renderer debugging, the macOS self-test supports URL selection, JavaScript probes, screenshots, and multi-tab memory logging. Existing documentation records test results, but those results were **not** rerun or independently validated during this source inspection.

## 7. Important Qualifications and Limitations

### Version Metadata

Version metadata is not fully synchronized:

- `CHANGELOG.md`: **1.3.0**.
- macOS `Info.plist`: **1.1**.
- iOS `Info.plist`: **1.0**.

These values describe the inspected source, not a claim that all platform bundles identify themselves as release 1.3.0.

### Test Output and Measurements

- macOS self-tests primarily produce diagnostic logs; a `SELFTEST OK` line alone does not prove rendering succeeded.
- The 100-site list is test input, not a compatibility certification.
- Default native website batch tests exercise WebKit rather than necessarily testing Aurora's custom renderer.
- Documented 50-tab memory measurements are historical local-demo observations, not general guarantees.
- The memory probe combines main-process footprint with RSS from matching WebKit helper processes; it is not a strict, application-attributed total-memory measurement.
- Windows unit tests cover window placement, not broad browser functionality.

### Runtime and Platform Boundaries

- Custom rendering is not production-complete web compatibility.
- Website scripting uses host-browser execution followed by a DOM snapshot, not a continuously connected custom runtime.
- Native network bridges are simplified Fetch substitutes and do not explicitly synchronize with the WebView cookie jar; custom-engine requests should not be assumed to reuse current website login sessions.
- macOS/iOS page translation sends the original URL to a third-party service; it is not local translation.
- Desktop session restoration saves selected URL/window state, not complete live page state.
- Windows and iOS do not currently share macOS's tab-hibernation implementation.
- Apple builds use ad-hoc signing rather than a complete notarized distribution process.

## 8. Bottom Line

**Aurora is best understood as a browser-engine laboratory packaged inside usable native browser shells.**

Its most substantial custom work is the JavaScript HTML/CSS/layout/Canvas pipeline, supported by an incremental C++/WASM implementation. The native shells make ordinary browsing possible through WebKit/WebView2, while macOS additionally provides tab hibernation and the newest opt-in real-website custom-rendering workflow.

It is a meaningful experimental renderer, not merely a WebView wrapper, but it is **not yet an independent, production-compatible browser engine**.

---

## 9. 验收汇报 · 2026-12-04

> **环境**　macOS 14.8.7 · Intel i5-8210Y · DPR 1 · 60 Hz　
> **提交**　`42485d9`（HEAD 与远端一致）　
> **结论**　M1 / M2 / M3 / M5 达标；M4 原生渲染与 UI 烟测未通过

### 9.1 里程碑状态

| 里程碑 | 主题 | 状态 | 关键指标 |
|:--|:--|:--:|:--|
| **M1** | 自渲染真实网页 | ✓ 通过 | 站点矩阵 p0 **18/20（90%）** |
| **M2** | 共享渲染内核 | ✓ 通过 | units **4/4** · app **11/11** |
| **M3** | 原生页面脚本运行时 | ✓ 通过 | DOM 桥 **18/18** · smoke **6/6** · 生命周期 **7/7** |
| **M4** | 原生绘制与性能 | △ 部分 | native-unit / text 通过；primitives / images / media / scroll 未通过 |
| **M5** | 兼容与质量收口 | ✓ 通过 | 稳定性 **26 项** · 崩溃恢复 **10/10** · 内存 **652.9/653 MB** · WPT **43/63** |

### 9.2 通过项明细

| 套件 | 结果 | 说明 |
|:--|:--|:--|
| M2 units | 4/4 PASS | forms / layout / resource / timeline |
| M1·M2 app 渲染 | 11/11 PASS | baseline typeset·flex·table·forms·lab ＋ interaction ＋ rendering ＋ fallback-performance ＋ 3 个 negative |
| M3 DOM 桥 | 18/18 PASS | 连续 5 次稳定；内联脚本经 QuickJS 构建/修改 DOM，内核渲染与静态 HTML 等价 |
| M3 QuickJS / 生命周期 | PASS | smoke 6/6；原生自检 7/7（20 次导航后 live=1，无泄漏） |
| M5 稳定性 | 26 项全 PASS | 崩溃恢复 10/10，单次崩溃影响面 1 个标签，退避/熔断正常 |
| M5 内存基线 | valid=True | 50 标签 peak 652.9 MB / limit 653 MB |
| M1 站点矩阵 p0 | 18/20 rendered | 失败：gitee、wikipedia（`zero-boxes`） |
| M5 WPT 子集 | 43/63 | 既有结果（12-04），本轮未重跑 |

### 9.3 未通过项

#### M4 原生渲染

> 与 12-01 历史报告一致，非近期改动引入。

| 用例 | 现象 |
|:--|:--|
| `primitives` | linear gradient direction null |
| `images` | SVG 光栅化为纯白；GIF 动画 ticks=0 |
| `media` | 随文档滚动未生效（scrollY=0） |
| `scroll` | 12 帧、丢 11 帧、p95 333 ms —— 本机性能下 60 Hz 目标难达标 |

已通过：`native-unit`、`text`。

#### UI 烟测

- 编译通过，但 **15 项布局断言失败**：titlebar 共享内容区、tab 行高 44、omnibox 胶囊、新建标签按钮、溢出滚动、new tab 皮肤 / 品牌 / 宽度等。
- 判断：最近 UI 重构（设置面板重做、液态玻璃主题）后断言大概率滞后；需对照截图确认是否同时存在真实回归。

### 9.4 本轮修复的测试基建缺口

M3 引入 QuickJS 后，`macapp` 源码编译需要 `-import-objc-header macapp/AuroraQuickJS.h` 并链接 `.build/quickjs/libquickjs.a`。`tools/m4-native-test.py` 与 `tools/ui-smoke.py` 未同步该参数，导致两套件无法编译。已在 `42485d9` 补齐。

### 9.5 后续待办

1. 对照截图更新 `ui-smoke.py` 断言，区分断言滞后与真实 UI 回归。
2. 排查 M4 `images`（SVG / GIF）与 `media` 滚动。
3. 处理站点矩阵 gitee / wikipedia 的 `zero-boxes`。
