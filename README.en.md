English | [简体中文](README.md)

# Aurora Engine

A browser engine written from scratch in plain JavaScript, plus native macOS (WKWebView) and Windows (WPF + WebView2) shells. It does **not** use the system browser's layout engine — HTML parsing, CSS cascade, the box model, layout and painting are all implemented here, and the result is drawn onto a Canvas frame by frame.

> Goal: take a browser engine apart, explain it clearly, and write it down. Code comments are in Chinese; contributions of any language are welcome.

## Features

- **Full rendering pipeline**: HTML parsing → CSS parsing / selector matching → cascade & inheritance → box tree → layout → Canvas 2D painting
- **Layout**: block / inline / inline-block, floats & clearing, Flex, Grid, tables, absolute & fixed positioning, scroll containers
- **Styling**: cascade with `!important`, inline styles, inheritance, `em/rem/%/vw/vh`, `calc()/min()/max()/clamp()`, CSS variables `var()`, media queries, `::before/::after`, `@font-face`, gradients, shadows, radii, clipping
- **Isolated page scripts**: site scripts run inside a hidden iframe sandbox (`srcdoc` first, real URL as fallback); once the DOM settles it is serialized back and re-rendered by the engine, so JS-heavy pages still work
- **Native network bridge**: the shell proxies `fetch` through `URLSession`, bypassing WKWebView's CORS restrictions
- **Observable**: log panel, DOM tree / style panels, node/box/rule counters, and style/layout/paint timings
- **Self-testing**: env-var driven batch self-tests and performance probes (see below)

## Architecture

```
index.html + css/app.css     Shell UI (tabs, address bar, dev panels, start page)
js/app.js                    Shell logic: navigation, bookmarks, weather, settings, panels
js/engine.js                 Engine facade: load pipeline, sandbox, input, hit testing, history
js/html-parser.js            HTML → DOM tree
js/css-parser.js             CSS → rules / declarations
js/selectors.js              Selector parsing and matching
js/style.js                  Cascade, inheritance, units, shorthands
js/layout.js                 Box tree and layout (block/inline/float/Flex/Grid/table/positioning)
js/paint.js                  Canvas painting
macapp/main.swift            macOS shell (Cocoa + WebKit, native fetch/font bridge)
macapp/build.sh              One-command .app build
winapp/MainWindow.xaml        Windows shell (WPF + WebView2, tabs and downloads)
winapp/BrowserTab.cs          Tabs, virtual host mapping and native fetch/font bridge
```

Load pipeline:

1. The shell `fetch`es the HTML
2. **Progressive first paint**: parse the static HTML and paint immediately; the address bar updates right away
3. Page scripts run in the sandbox; when the DOM settles it is serialized back to HTML
4. Re-parse the script-produced HTML, recompute styles, layout and paint to replace the first paint

## Build & Run

### macOS

Requirements: macOS 11+, Xcode Command Line Tools (provides `xcrun swiftc`).

```bash
./macapp/build.sh          # produces dist/Aurora.app
open dist/Aurora.app
```

### Windows installer (recommended)

Download `Aurora-Setup-x.y.z-x64.exe` from [Releases](https://github.com/ikkjz/aurora-kernel/releases). It installs to `%LOCALAPPDATA%\Programs\Aurora` without administrator rights, creates a Start Menu entry and optionally a desktop shortcut. Uninstall from Windows Settings → Apps.

Microsoft Edge WebView2 Runtime is required. The installer runs its bundled bootstrapper when the runtime is missing; if that fails, install it from [Microsoft](https://developer.microsoft.com/edge/webview2/). A portable ZIP and `SHA256SUMS` are also attached.

### Windows from source

Requirements: Windows 10/11 x64, .NET 8 SDK, Microsoft Edge WebView2 Runtime.

```powershell
dotnet publish winapp/Aurora.Windows.csproj -c Release -r win-x64 --self-contained true -o dist/windows-x64
.\dist\windows-x64\Aurora.exe
```

Pushes to the `windows` branch run GitHub Actions on a Windows Runner and upload an `Aurora-Windows-x64` archive. The **Windows Build** workflow can also be started manually from the repository's **Actions** page.

### Releases driven by CHANGELOG

1. Include all release code and `CHANGELOG.md` in the **same push** to `windows`. Change the first heading to `## [1.2.0] - 2026-11-28`; the following section is the Release body.
2. `Windows Release` parses the version and notes, runs tests, builds WPF and the Inno Setup installer, then creates `v<version>`. No manual Release notes are needed.
3. An existing Release for that version is skipped, never overwritten. To build without publishing, run **Windows Release** manually with `dry_run` enabled.

Do not split code and CHANGELOG across two pushes: the first push could publish the previous code. Installers can only be produced on Windows; Linux performs static checks and unit tests only.

## Self-test & Profiling Probes

```bash
# Open a URL, print stats once the page settles, and take a screenshot
AURORA_SELFTEST=1 \
AURORA_SELFTEST_URL=https://developer.mozilla.org/en-US/ \
AURORA_SELFTEST_WAIT=30 \
AURORA_PROBE=/tmp/probe.js \
AURORA_SNAPSHOT=/tmp/shot.png \
./dist/Aurora.app/Contents/MacOS/Aurora
```

`AURORA_PROBE` points to a snippet that runs in the shell after load; its return value is printed as `PROBE ...`. For example:

```js
(function () {
  var e = AuroraApp.engine, s = e.getStats();
  return 'load=' + s.load + ' firstPaint=' + s.firstPaint + ' sandbox=' + s.sandbox +
    ' style=' + s.style + ' layout=' + s.layout + ' paint=' + s.paint;
})()
```

## Known Limitations

- Sandboxed `localStorage` / `sessionStorage` / `document.cookie` are now partitioned per origin and persisted, but they are still not real HTTP cookies (never sent with requests) and cannot read a site's existing login state
- Modern CSS is not fully covered (container queries, `@keyframes` animations, parts of Grid, …); `:has()`, `text-overflow: ellipsis`, `position: sticky` and `transition` are supported
- No multi-process or per-tab isolation: all tabs share one Canvas and one main thread
- Weather location sends requests to third-party IP services and only approximates the egress IP location; it may fail on domestic networks and fall back to Beijing
- The Windows shell requires WebView2 Runtime; downloads, menu details and window effects may differ slightly between macOS and Windows

## Contributing

- Open an issue with the symptom, the URL that reproduces it, and a screenshot — `getStats()` numbers help
- Before opening a PR, run the self-test above to make sure nothing regressed
- Conventions: comments in Chinese; **no site-specific hacks** — fix problems in the engine; make sure `index.html` and `js/*` still parse
- Priorities: incremental style/layout, broader CSS support, animations and transitions, per-tab isolation

Roadmap: [#1](https://github.com/ikkjz/aurora-kernel/issues/1) · Newcomer tasks: [#2](https://github.com/ikkjz/aurora-kernel/issues/2)

## License

[GPL-3.0](LICENSE)
