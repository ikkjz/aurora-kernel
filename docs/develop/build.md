---
title: 从源码构建
description: Web 外壳、macOS、Windows、iOS 与 C++/WASM 内核的本地构建方式。
---

# 从源码构建

Aurora 的构建入口按平台分开：Web 外壳只需要静态服务器，macOS/iOS 使用 shell 脚本，Windows 使用 .NET SDK，WASM 内核可选。安装包构建由 CI 完成，本地通常只需要能跑起来。

## 环境要求

| 目标 | 需要 |
| --- | --- |
| 通用 | Node.js 20+（构建脚本读取 changelog）、Git |
| Web 外壳 | 任意静态文件服务器 |
| macOS | macOS 11+、Xcode Command Line Tools、Swift |
| Windows | Windows 10/11 x64、.NET 8 SDK、WebView2 Runtime（运行时） |
| iOS | Xcode、iOS SDK；模拟器目标当前为 x86_64 |
| WASM | Zig，或带 `clang++` / `wasm-ld` 的 emsdk；可选 |
| 安装包 | Inno Setup 6（仅 Windows 安装包） |
| 测试脚本 | Python 3（WPT、站点矩阵、M5 工具） |

`node tools/changelog.mjs version` 是构建脚本读取版本的入口。仓库的版本号唯一来源是 `changelog/changelog.md`。

## Web 外壳

仓库根目录的 `index.html` 可以直接由静态服务器提供：

```bash
# 任选一种静态服务器
pnpm dlx serve -l 8099 .
# 或
python3 -m http.server 8099
```

打开 `http://127.0.0.1:8099/`。`assets/kernel.wasm` 不存在时，内核会自动使用纯 JavaScript 路径。

::: tip 这是外壳，不是完整原生能力
在普通浏览器里运行 Web 外壳时，下载、会话恢复、系统菜单等原生能力不可用；它适合快速查看 UI、起始页与内核示例。
:::

## macOS

```bash
./macapp/build.sh
open dist/Aurora.app
```

构建脚本会：

1. 从 `changelog/changelog.md` 读取版本（可用 `AURORA_VERSION` 覆盖）。
2. 编译 `third_party/quickjs` 为静态库。
3. 编译 `macapp/*.swift`，链接 Cocoa、WebKit、Metal、CoreText、ImageIO、AVFoundation 等框架。
4. 复制 `index.html`、`css/`、`js/`、`assets/` 到应用包。
5. 尝试运行 `kernel/build-wasm.sh`；失败或缺少工具链时跳过。
6. 使用 ad-hoc 签名（`codesign --sign -`）。

产物：`dist/Aurora.app`。需要生成 DMG 时：

```bash
hdiutil create -volname "Aurora" -srcfolder "dist/Aurora.app" -ov -format UDZO "dist/Aurora-macos.dmg"
```

## Windows

```powershell
dotnet publish winapp/Aurora.Windows.csproj -c Release -r win-x64 --self-contained true -o dist/windows-x64
.\dist\windows-x64\Aurora.exe
```

发布目录包含 `Aurora.exe` 与 `web/` 静态资源。运行需要 WebView2 Runtime；构建本身不需要。

发布版本号可以通过 MSBuild 属性传入，CI 会同时设置 `Version`、`AssemblyVersion` 与 `FileVersion`：

```powershell
dotnet publish winapp/Aurora.Windows.csproj -c Release -r win-x64 --self-contained true `
  -p:Version=1.4.0-pre -p:AssemblyVersion=1.4.0.0 -p:FileVersion=1.4.0.0 `
  -o dist/windows-x64
```

### Windows 单元测试

```powershell
dotnet test winapp.tests/Aurora.Windows.Tests.csproj -c Release
```

测试覆盖窗口几何与多显示器边界修正，不覆盖浏览器整体。

## iOS

```bash
# 模拟器构建验证
./iosapp/build.sh simulator

# 真机构建：产出未签名 IPA，侧载前仍需重签
./iosapp/build.sh
```

产物：

- 模拟器：`dist/ios-sim/Aurora.app`
- 真机：`dist/Aurora-iOS-unsigned.ipa`

模拟器目标当前是 `x86_64-apple-ios14.0-simulator`。iOS 版本主要用于外壳与内核链路验证，功能完整度低于 macOS。

## C++/WASM 内核

WASM 是可选的加速层，不影响 JavaScript 基线运行：

```bash
./kernel/build-wasm.sh
```

产物：`assets/kernel.wasm`。该文件被 `.gitignore` 忽略，不应提交。

工具链探测顺序：

1. `EMSDK` 环境变量指向的 emsdk。
2. `third_party/emsdk`、`/tmp/emsdk`、`~/emsdk`。
3. `ZIG_DIR` 指向的 Zig，或 `zig` 命令。
4. `/tmp/zig-*`、`~/zig`。
5. Python 包 `ziglang` 提供的 Zig。

Zig 体积远小于 emsdk，是优先选择。两者都不存在时脚本安静跳过，应用继续使用 JavaScript。加载时还会校验 ABI 版本、导出函数与结构尺寸；任何一项不匹配都会回退。

::: warning 布局仍以 JS 为主
CSS 解析、媒体查询与选择器可以机会性使用 WASM；常规布局仍走 JavaScript。不要因为 `assets/kernel.wasm` 存在就假设所有布局都已下推。
:::

## 构建 Windows 安装包

安装包由 [Inno Setup](https://jrsoftware.org/isinfo.php) 编译，CI 会自动下载 WebView2 Bootstrapper：

```powershell
# 1. 先完成 dist/windows-x64 发布
# 2. 准备 dist/webview2/MicrosoftEdgeWebview2Setup.exe
#    CI 使用 https://go.microsoft.com/fwlink/p/?LinkId=212470 下载
# 3. 静态检查安装器脚本
node tools/check-iss.mjs

# 4. 编译
& "C:\Program Files (x86)\Inno Setup 6\ISCC.exe" "/DMyVersion=$(node tools/changelog.mjs version)" installer/Aurora.iss
```

产物：`dist/Aurora-Setup-<version>-x64.exe`。安装器按用户安装到 `%LOCALAPPDATA%\Programs\Aurora`，并检测 WebView2。

## 版本同步

不要手改各平台版本号。先修改 `changelog/changelog.md` 首节，然后：

```bash
node tools/changelog.mjs version   # 读取当前版本
node tools/version.mjs --check     # 检查各平台版本是否一致
node tools/version.mjs --write     # 同步到平台文件
```

`--write` 会更新：

- `js/version.js`
- `winapp/Aurora.Windows.csproj`
- `macapp/Info.plist`
- `iosapp/Info.plist`
- `installer/Aurora.iss`

## 文档站

本站位于 `docs/`，使用 VitePress：

```bash
cd docs
pnpm install
pnpm dev       # 本地预览
pnpm build     # 生成静态文件到 docs/.vitepress/dist
pnpm preview   # 预览构建结果
```

部署到 GitHub Pages 时，`DOCS_BASE` 决定资源前缀，默认 `/aurora-kernel/`。项目页、用户页与自定义域名需要不同的 base，详见 `docs/README.md`。

## 常见构建问题

| 现象 | 处理 |
| --- | --- |
| `xcrun: error` 或找不到 Swift | 运行 `xcode-select --install`，确认 Xcode CLT 已就绪 |
| macOS 构建找不到 QuickJS | 确认 `third_party/quickjs` 存在且可编译 |
| Windows 启动空白或 WebView2 初始化失败 | 安装 Microsoft Edge WebView2 Runtime |
| `dotnet` 找不到 | 安装 .NET 8 SDK，并确认 `dotnet --info` 正常 |
| WASM 构建被跳过 | 安装 Zig 或 emsdk，或设置 `ZIG_DIR` / `EMSDK` |
| 构建脚本读不到版本 | 确认 `changelog/changelog.md` 首节格式为 `## [x.y.z] - YYYY-MM-DD` |
| 安装包编译失败 | 确认 `dist/windows-x64` 与 `dist/webview2` 已准备好 |

## 下一步

- [测试与自检](/develop/testing)
- [版本与发布](/develop/release)
- [架构总览](/develop/architecture)