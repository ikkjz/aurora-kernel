---
title: 架构总览
description: Aurora 的原生外壳、Web 外壳、JavaScript 渲染内核与 C++/WASM 计算层的分工。
---

# 架构总览

Aurora 由四层组成：原生外壳、共享 Web 外壳、JavaScript 渲染内核，以及可选的 C++/WebAssembly 计算层。理解这四层的关系，比记住某个文件更重要。

```text
┌──────────────────────────────────────────────┐
│ 原生外壳                                      │
│ Windows: WPF + WebView2                      │
│ macOS: AppKit + WKWebView                    │
│ iOS: UIKit + WKWebView                       │
└──────────────────────┬───────────────────────┘
                       │ 窗口 / 标签 / 下载 / 网络 / 脚本桥
┌──────────────────────▼───────────────────────┐
│ Web 外壳                                      │
│ index.html · css/app.css · js/app.js          │
│ 起始页、标签、设置、书签、面板、密码库          │
└──────────────────────┬───────────────────────┘
                       │ 引擎门面
┌──────────────────────▼───────────────────────┐
│ Aurora 渲染内核（JavaScript 基线）             │
│ html-parser → css-parser → selectors          │
│ → style → layout → paint                      │
└──────────────────────┬───────────────────────┘
                       │ 可选下推
┌──────────────────────▼───────────────────────┐
│ C++ / WebAssembly（kernel/）                  │
│ CSS、媒体查询、选择器、样式级联、布局、         │
│ Display List                                  │
└──────────────────────────────────────────────┘
```

## 两条渲染路径

### 系统 WebView 路径

Windows 使用 WebView2，macOS/iOS 使用 WKWebView。这条路径保留完整的网站 JavaScript、Cookie、媒体播放与站点兼容性；在需要完整兼容性时，它是更稳妥的选择。

### 自研内核路径

Aurora 自己完成 HTML 解析、DOM 构建、CSS 解析与选择器匹配、样式级联、盒树布局和 Canvas 绘制。它用于：

- 内置示例页与特性实验室
- 渲染链路验证与性能测量
- 真实网页的实验性加载

::: tip 平台与版本差异
不同平台、不同版本对“哪些地址进入自研内核”的默认路由可能不同。以对应版本的 `winapp/`、`macapp/`、`iosapp/` 源码和实际界面为准。
:::

## Web 外壳与内核的分工

| 层 | 负责 |
| --- | --- |
| 原生外壳 | 窗口、标签、下载、会话恢复、系统菜单、网络与脚本桥、休眠策略 |
| Web 外壳 | 起始页、地址栏、设置、书签、快捷方式、面板、密码库、主题 |
| Aurora 内核 | HTML/CSS 解析、选择器、级联、布局、绘制、交互命中测试、统计 |
| C++/WASM | 把适合下推的计算搬到线性内存中执行，失败时回退 JavaScript |

原生外壳不实现 CSS 解析或样式级联（macOS 另有可选的实验性原生绘制桥）；Web 外壳不直接操作原生窗口。二者通过受限桥接通信，远程 WebView 页面不注入外壳桥。

## JavaScript 模块

| 文件 | 职责 |
| --- | --- |
| `js/engine.js` | 引擎门面：加载、脚本沙箱、样式/布局/绘制调度、历史、滚动、命中测试、统计 |
| `js/html-parser.js` | HTML 词法分析与 DOM 构建、基础容错、序列化、简化 Shadow DOM 展开 |
| `js/css-parser.js` | CSS 规则、声明、嵌套媒体规则、`@font-face`、媒体查询求值 |
| `js/selectors.js` | 选择器解析与匹配：组合器、属性、结构/状态伪类、`:not()` / `:is()` / `:has()` |
| `js/style.js` | 默认样式、规则索引、级联、特异性、继承、变量、简写、颜色、长度、伪元素 |
| `js/layout.js` | 盒树与块/行内/Flex/Grid/表格/定位布局、文本换行、命中测试 |
| `js/paint.js` | Canvas 绘制、Display List 执行、文本、图片、控件、背景、边框、SVG |
| `js/kernel.js` | WASM 加载、ABI 校验、线性内存序列化、导出调用、回退 |
| `js/perf.js` | 自适应画质与渐进绘制预算 |
| `js/app.js` | Web 外壳 UI 与状态：标签、导航、设置、起始页、书签、密码库、面板 |
| `js/samples.js` | 内置示例页：起始、排版、Flex、表单、表格、特性实验室 |

辅助模块还包括 `entities.js`（字符实体）、`forms.js`、`text-input.js`、`passwords.js`、`timeline.js`、`update.js`、`version.js`、`visual-tree.js`、`invalidation.js` 与 `native-paint.js`。

## 页面加载流程

1. 原生外壳或页面桥获取 HTML。
2. 内核先解析静态 HTML，完成第一版样式、布局和绘制。
3. 页面需要脚本时，在沙箱中执行并等待 DOM 稳定。
4. 序列化脚本执行后的 DOM，再由内核重新解析并完成最终渲染。
5. 图片、字体与外链样式异步就绪后合并刷新，避免重复整页重排。
6. 统计信息写入引擎状态，供开发者面板与自检读取。

脚本沙箱的边界很重要：Aurora 不提供自己的完整 JavaScript 引擎（macOS 另有 QuickJS 宿主实验），也不会把站点脚本的持续交互与绘制页面做双向同步。它渲染的是脚本执行后的 DOM 快照。

## C++/WASM 层

`kernel/` 是渐进迁移，不是一次性重写：

- 使用扁平记录和偏移量在 JavaScript 与线性内存之间传递数据，避免跨边界复制大量对象。
- 生成的模块不依赖 WASI，也不需要 Emscripten 生成的 JavaScript 胶水运行时。
- 加载时校验 ABI 版本、导出函数与结构尺寸；不匹配直接回退。
- `kernel/build-wasm.sh` 优先使用 Zig，其次使用 emsdk；两者都不存在时静默跳过，应用继续使用 JavaScript。
- 构建产物 `assets/kernel.wasm` 是生成文件，已被 `.gitignore` 忽略。

当前能力分布：

- CSS 解析、媒体查询与选择器匹配可以机会性使用 WASM。
- 常规布局仍以 JavaScript 为主；C++ 布局 API 已实现部分能力，但按特性逐项探测。
- C++ 样式级联与 Display List 是可选路径，默认并不全部启用。
- 不要只看 `aurora_layout_ready()` 一个标志判断全部能力；每个特性有独立的就绪检查。

## 原生外壳

| 平台 | 技术栈 | 当前重点 |
| --- | --- | --- |
| macOS | Swift + AppKit + WKWebView | 多标签休眠、共享进程池、原生网络/字体/绘制桥、QuickJS 页面脚本宿主 |
| Windows | C# + .NET 8 WPF + WebView2 | 标签、下载、历史、会话、主题、内置 Web 资源虚拟主机 |
| iOS | Swift + UIKit + WKWebView | 外壳、标签、翻译与包内起始页加载，功能完整度低于桌面端 |

### 多标签休眠（macOS）

- 所有标签默认共享一个 `WKProcessPool`。
- 默认最多保留 7 个存活页面：当前页加最近使用的 6 个后台页。
- 超出上限后按 LRU 休眠最久未使用的后台标签。
- 系统内存 warning/critical 时进一步收缩到仅保留当前页。
- 休眠前保存 URL、滚动位置、可恢复历史与小尺寸缩略图，然后销毁 `WKWebView`。
- 切回休眠标签时重建视图、加载地址并恢复滚动位置。
- 加载或下载中的页面暂缓休眠。
- 尚未销毁的自研内核后台页会释放全尺寸 Canvas、图片、布局与 Display List 缓存。

`AURORA_PROCESS_ISOLATION=per-tab` 会为每个标签分配独立进程池与非持久化数据存储，崩溃隔离更好，但内存更高，因此不是默认值。

## 目录地图

```text
index.html / css/ / js/     共享 Web 外壳与 JavaScript 内核
kernel/                     C++ 数据结构、布局/绘制实现与 WASM 构建脚本
macapp/                     macOS 原生外壳
iosapp/                     iOS 原生外壳
winapp/                     Windows 原生外壳
winapp.tests/               Windows 窗口几何单元测试
installer/                  Inno Setup 安装器与中文语言文件
tools/                      Node/Python 测试、基准、发布与版本工具
tests/                      WPT 夹具与站点清单
changelog/                  版本号与 Release 正文的唯一来源
.github/workflows/          安装包构建与 tag 发布
docs/                       当前这个 VitePress 文档站
```

## 设计约束

1. **JavaScript 始终是完整基线。** WASM 不可用时，项目仍然能运行。
2. **失败就回退，不输出半成品。** ABI 不匹配、导出缺失或能力未就绪时回到 JS。
3. **不做站点特判。** 兼容性问题优先在内核层解决。
4. **保持可观测。** 节点、盒、规则计数与样式/布局/绘制耗时是一等公民。
5. **注释使用中文。** 这是仓库的既有约定，也方便中文读者顺着代码阅读。

## 接下来

- [从源码构建](/develop/build)
- [测试与自检](/develop/testing)
- [版本与发布](/develop/release)