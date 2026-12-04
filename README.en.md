English | [简体中文](README.md)

# Aurora Browser & Kernel

Aurora is an experimental browser project for learning and engineering validation. It combines native browser shells with a custom rendering engine covering HTML parsing, CSS cascade, box-tree construction, layout, and Canvas painting.

It is not a thin wrapper around browser APIs, and it does not attempt to replace Chromium. Its goal is to expose the internal stages of a browser so that every rule, box, and paint operation can be inspected, measured, and tested.

> The repository includes a complete JavaScript baseline, a gradually migrated C++/WebAssembly computation kernel, and native macOS, iOS, and Windows shells.

## Highlights

- **Full rendering pipeline**: HTML → DOM → CSS rules → selector matching → cascade and inheritance → box tree → layout → Canvas 2D painting.
- **Layout**: block, inline, inline-block, floats and clearing, Flex, Grid, tables, absolute/fixed positioning, and scroll containers.
- **Styling**: `!important`, inline styles, inheritance, CSS variables, media queries, `calc()/min()/max()/clamp()`, pseudo-elements, `@font-face`, gradients, shadows, radii, and clipping.
- **Sandboxed site scripts**: scripts run in a hidden iframe; once the DOM settles, it is serialized back and rendered by the custom engine.
- **Progressive first paint**: static HTML is rendered before script-produced output is ready.
- **Optional C++/WASM acceleration**: CSS parsing, media queries, selectors, parts of cascade and layout, and Display List generation can be delegated to WASM, with automatic JavaScript fallback.
- **Native resource bridges**: native networking and resource loading connect the custom engine to each platform shell.
- **Observable**: DOM/style inspectors, logs, node/box/rule counts, and style/layout/paint timings.

## Tabs and Memory Management

The macOS shell uses a shared `WKProcessPool`, multiple tab views, and background hibernation:

- All tabs share one WebKit process pool.
- At most **7 live pages** are retained by default: the active page and the six most recently used background pages.
- Older background tabs are hibernated using LRU; system memory pressure reduces the live set to the active page.
- Hibernation saves the URL, scroll position, restorable navigation history, and a small thumbnail before destroying the `WKWebView`.
- Activating a hibernated tab recreates the view, reloads the address, and restores scrolling.
- Loading pages and active downloads are protected from hibernation.
- Background custom-engine pages also release full-size canvases, images, layout results, and Display List caches even before full hibernation.

### 50-tab measurement

The test opened 50 `aurora://kernel?page=lab` tabs sequentially, waited for the set to settle, and then reactivated the oldest tab.

| Stage | Live | Hibernated | Observed memory |
| --- | ---: | ---: | ---: |
| Created | 7 | 43 | ~661 MB |
| Settled | 7 | 43 | ~594 MB |
| Oldest tab restored | 7 | 43 | ~595 MB |

The self-test reports the main process `phys_footprint` plus WebKit helper-process RSS. It is intended for same-machine comparisons, not as a formal cross-platform benchmark. Real sites vary with DOM size, images, scripts, and page behavior.

## Architecture

```text
index.html + css/app.css       Web shell UI and developer panels
js/app.js                      Shell state, navigation, settings, and panels
js/engine.js                   Load pipeline, history, input, and background dormancy
js/html-parser.js              HTML parser and DOM construction
js/css-parser.js               CSS rules, declarations, and units
js/selectors.js                Selector parsing and matching
js/style.js                    Cascade, inheritance, shorthand, and variables
js/layout.js                   Box tree and block/inline/Flex/Grid/table layout
js/paint.js                    Canvas painting and Display List execution
js/kernel.js                   JavaScript ↔ WASM ABI bridge, validation, and fallback
kernel/include/                C++ data structures and ABI contracts
kernel/src/                    C++ CSS, selectors, layout, and Display List code
kernel/build-wasm.sh           Zig/emsdk → standalone WebAssembly build
macapp/                        Cocoa + WKWebView shell and tab hibernation
iosapp/                        UIKit + WKWebView shell and bundled-resource loading
winapp/                        WPF + WebView2 shell, tabs, and downloads
.github/workflows/             Windows EXE and macOS DMG package builds
```

### Load pipeline

1. The native shell or resource bridge obtains the HTML.
2. The custom engine parses static HTML and produces an initial style, layout, and paint.
3. If required, site scripts run in a sandbox until the DOM stabilizes.
4. The script-produced DOM is serialized and rendered by the custom engine.
5. Images, fonts, and external styles trigger coalesced updates instead of redundant full reflows.

### JavaScript and C++/WASM

Migration is deliberately incremental. JavaScript remains the complete baseline while C++/WASM takes over individual computation modules. WASM load failures, ABI mismatches, missing exports, and unsupported layout features fall back to JavaScript rather than returning partial results.

The ABI uses linear memory and flat binary data to reduce cross-boundary object copies. The WASM output has no WASI dependency and requires no JavaScript glue runtime.

## Build & Run

### macOS

Requirements: macOS 11+ and Xcode Command Line Tools.

```bash
./macapp/build.sh
open dist/Aurora.app
```

The build script tries Zig first and emsdk second to produce `assets/kernel.wasm`. If neither is installed, it skips WASM compilation and the application continues with the JavaScript engine.

### Windows installer (recommended)

Download `Aurora-Setup-x.y.z-x64.exe` from [Releases](https://github.com/ikkjz/aurora-kernel/releases). It installs to `%LOCALAPPDATA%\Programs\Aurora` without administrator rights, creates a Start Menu entry and optionally a desktop shortcut. Uninstall from Windows Settings → Apps.

Microsoft Edge WebView2 Runtime is required. The installer runs its bundled bootstrapper when the runtime is missing; if that fails, install it from [Microsoft](https://developer.microsoft.com/edge/webview2/). The formal Windows distribution is an Inno Setup EXE; no portable ZIP or `SHA256SUMS` is provided.

The macOS package is a DMG: CI builds `Aurora.app` and then creates `Aurora-macos.dmg`. Use the [Releases](https://github.com/ikkjz/aurora-kernel/releases) page for packages and update notes.

### Windows from source

Requirements: Windows 10/11 x64, .NET 8 SDK, and Microsoft Edge WebView2 Runtime.

```powershell
dotnet publish winapp/Aurora.Windows.csproj -c Release -r win-x64 --self-contained true -o dist/windows-x64
.\dist\windows-x64\Aurora.exe
```

Pushes to `main` trigger **Build Installers**. The Windows runner checks JavaScript syntax, runs .NET tests, and builds an Inno Setup installer; the macOS runner builds a DMG. Both are uploaded as Actions Artifacts, and the workflow also supports manual dispatch.

### iOS

```bash
./iosapp/build.sh simulator   # Simulator build validation
./iosapp/build.sh             # Unsigned IPA; re-signing is required before sideloading
```

iOS currently validates the shell and engine integration. The new hibernation and memory-pressure policy is implemented first on macOS.

## Self-tests and Profiling

### Single page

```bash
AURORA_SELFTEST=1 \
AURORA_SELFTEST_URL=https://example.com \
AURORA_SELFTEST_WAIT=30 \
./dist/Aurora.app/Contents/MacOS/Aurora
```

Use `AURORA_PROBE=/tmp/probe.js` to run a profiling snippet and `AURORA_SNAPSHOT=/tmp/shot.png` to save a screenshot.

```js
(function () {
  var e = AuroraApp.engine, s = e.getStats();
  return 'load=' + s.load + ' firstPaint=' + s.firstPaint +
    ' style=' + s.style + ' layout=' + s.layout + ' paint=' + s.paint;
})()
```

### 50-tab memory stress test

```bash
AURORA_SELFTEST=1 \
AURORA_MEMORY_STRESS=50 \
AURORA_SELFTEST_WAIT=8 \
./dist/Aurora.app/Contents/MacOS/Aurora
```

The runner creates tabs sequentially, reports live/hibernated counts and memory, then restores the oldest tab. `AURORA_MEMORY_URL` can select another test page.

### Memory-policy controls

```bash
# Change the live-page limit; default: 7
AURORA_LIVE_TABS=7 ./dist/Aurora.app/Contents/MacOS/Aurora

# Disable hibernation for baseline measurements
AURORA_HIBERNATION=0 AURORA_SELFTEST=1 AURORA_MEMORY_STRESS=50 \
./dist/Aurora.app/Contents/MacOS/Aurora

# Enable navigation and bridge diagnostics
AURORA_DEBUG=1 ./dist/Aurora.app/Contents/MacOS/Aurora
```

## Known Limitations

- The custom engine does not cover every modern web standard and is not a production replacement for Chromium-grade compatibility.
- System-rendered pages remain managed by WebKit/WebView2, whose helper-process memory is ultimately controlled by the OS.
- Hibernated tabs reload on activation. URL, scrolling, and restorable history are recovered, but live DOM, form input, WASM instances, and script heaps are not preserved.
- Sandbox storage is not equivalent to real HTTP cookies and cannot access existing website login sessions.
- The 50-tab figures come from a fixed local demo page and do not guarantee the same result for every heavy website.
- Weather location sends requests to third-party IP services and only approximates the egress IP location; it may fail on domestic networks and fall back to Beijing.
- Platform capabilities, menu details, and download behavior still differ across macOS, iOS, and Windows.

## Contributing

- Include the symptom, reproduction URL, screenshot, and `getStats()` output in issues when possible.
- Run relevant self-tests before opening a PR and check box counts, node counts, and real-page navigation for regressions.
- Code comments are written in Chinese. Avoid site-specific hacks; fix problems in the engine layer.
- Priorities include incremental style/layout, broader CSS coverage, shared cross-platform hibernation, and more real-site compatibility tests.

Roadmap: [#1](https://github.com/ikkjz/aurora-kernel/issues/1) · Newcomer tasks: [#2](https://github.com/ikkjz/aurora-kernel/issues/2)

## License

[GPL-3.0](LICENSE)
