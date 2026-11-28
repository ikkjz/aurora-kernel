简体中文 | [English](README.en.md)

# Aurora 内核

一个用纯 JavaScript 从零实现的浏览器内核，外加一个 macOS 的 WKWebView 外壳。它不调用系统浏览器的排版引擎——HTML 解析、CSS 层叠、盒模型、布局、绘制全部自己实现，最终把页面逐帧画到一块 Canvas 上。

> 目标：把「浏览器内核」拆开、讲清楚、写明白。代码注释全部为中文，欢迎一起共建。

## 特性

- **完整渲染流水线**：HTML 解析 → CSS 解析/选择器匹配 → 样式层叠与继承 → 盒树构建 → 布局 → Canvas 2D 绘制
- **布局能力**：块级/行内/行内块、浮动与清除、Flex、Grid、表格、绝对/固定定位、滚动容器
- **样式能力**：层叠与 `!important`、内联样式、继承、`em/rem/%/vw/vh` 等单位、`calc()/min()/max()/clamp()`、CSS 变量 `var()`、媒体查询、`::before/::after`、`@font-face`、渐变/阴影/圆角/裁剪
- **站点脚本隔离执行**：脚本放在隐藏 iframe 沙箱里跑（`srcdoc` 优先，真实 URL 兜底），DOM 稳定后序列化回内核重新解析渲染，兼容依赖脚本动态建 DOM 的页面
- **原生网络桥**：外壳用 `URLSession` 代理 `fetch`，绕开 WKWebView 的 CORS 限制
- **可观测**：内置日志面板、DOM 树 / 样式面板、节点/盒/规则计数与样式/布局/绘制耗时统计
- **可自检**：环境变量驱动的批处理自检与性能探针（见下文）

## 架构

```
index.html + css/app.css     外壳 UI（标签页、地址栏、开发者面板、起始页）
js/app.js                    外壳逻辑：导航、收藏、天气、设置、面板
js/engine.js                 引擎门面：加载流水线、沙箱、交互、命中测试、历史
js/html-parser.js            HTML → DOM 树
js/css-parser.js             CSS → 规则/声明
js/selectors.js              选择器解析与匹配
js/style.js                  样式层叠、继承、单位换算、简写展开
js/layout.js                 盒树构建与布局（块/行内/浮动/Flex/Grid/表格/定位）
js/paint.js                  Canvas 绘制
macapp/main.swift            macOS 外壳（Cocoa + WebKit，原生 fetch/字体桥）
macapp/build.sh              一键构建 .app
```

页面加载流水：

1. 外壳 `fetch` 拿到 HTML
2. **渐进首屏**：先解析静态 HTML 并立刻绘制一版，地址栏同步更新
3. 脚本沙箱运行站点脚本，等 DOM 稳定后序列化回 HTML
4. 用脚本结果重新解析、计算样式、布局、绘制，替换首屏

## 构建与运行

要求：macOS 11+，安装 Xcode Command Line Tools（提供 `xcrun swiftc`）。

```bash
./macapp/build.sh          # 产出 dist/Aurora.app
open dist/Aurora.app
```

## 自检与性能探针

```bash
# 打开一个网址，等页面稳定后打印统计并截图
AURORA_SELFTEST=1 \
AURORA_SELFTEST_URL=https://developer.mozilla.org/zh-CN/ \
AURORA_SELFTEST_WAIT=30 \
AURORA_PROBE=/tmp/probe.js \
AURORA_SNAPSHOT=/tmp/shot.png \
./dist/Aurora.app/Contents/MacOS/Aurora
```

`AURORA_PROBE` 指向一段 JS，加载完成后在外壳里执行，返回值会打印成 `PROBE ...`。例如：

```js
(function () {
  var e = AuroraApp.engine, s = e.getStats();
  return 'load=' + s.load + ' firstPaint=' + s.firstPaint + ' sandbox=' + s.sandbox +
    ' style=' + s.style + ' layout=' + s.layout + ' paint=' + s.paint;
})()
```

## 已知限制

- 沙箱里的 `localStorage` / `sessionStorage` / `document.cookie` 已按 origin 分区并持久化，但仍不是真实 HTTP Cookie（不随请求发送），也拿不到站点已有的登录态
- 现代 CSS 尚未全覆盖（如 container queries、`@keyframes` 动画、部分 Grid 子特性）；`:has()`、`text-overflow: ellipsis`、`position: sticky`、`transition` 已支持
- 没有多进程/多标签隔离，所有标签页共享同一个 Canvas 与主线程
- 只支持 macOS 外壳；内核本身是纯 JS，理论上可以移植到其他宿主

## 参与共建

- 提 Issue 描述现象 + 复现网址 + 截图，最好附上 `getStats()` 数据
- 提 PR 前请跑一次上面的自检，确认没有引入回归
- 约定：代码注释用中文；**不要写站点特判/hack**，问题在内核层修；提交前保证 `index.html` 与 `js/*` 语法可解析
- 优先方向：样式计算与布局的增量更新、更完整的 CSS 支持、动画与过渡、多标签隔离

路线图：[#1](https://github.com/ikkjz/aurora-kernel/issues/1) · 新手任务：[#2](https://github.com/ikkjz/aurora-kernel/issues/2)

## 许可证

[GPL-3.0](LICENSE)
