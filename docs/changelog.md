---
title: 更新日志
description: Aurora 近期版本的主要变化与已知说明。
---

# 更新日志

完整版本历史与 Release 正文以仓库中的 [`changelog/changelog.md`](https://github.com/ikkjz/aurora-kernel/blob/main/changelog/changelog.md) 为准。下面是近期版本的重点摘录。

<div class="release-timeline">
  <article class="release-card">
    <div class="release-meta">
      <span class="release-version">1.4.0-pre</span>
      <span class="release-date">2026-12-04</span>
      <span class="release-badge">预发布</span>
    </div>
    <h2>液态玻璃、6 套主题与 tag 发布流水线</h2>
    <ul>
      <li>浏览器外壳升级为液态玻璃风格：毛玻璃、边缘高光、多层阴影、更大圆角与滚动动态模糊。</li>
      <li>新增 6 套主题：跟随系统、浅色、深色、液态玻璃 · 亮、液态玻璃 · 暗、极光；多标签同步。</li>
      <li>“关于”面板显示版本并检查 GitHub 最新 Release；Windows、macOS 与 iOS 注入真实程序版本。</li>
      <li>新增结构化 Issue 表单；版本号与 Release 正文统一来自 changelog，推送 tag 自动构建三端并发布。</li>
      <li>安装器补充简体中文语言许可与向导插图；Windows 仍需要 Microsoft Edge WebView2 Runtime。</li>
    </ul>
  </article>

  <article class="release-card">
    <div class="release-meta">
      <span class="release-version">1.3.0</span>
      <span class="release-date">2026-11-29</span>
    </div>
    <h2>多标签休眠与内存策略</h2>
    <ul>
      <li>macOS 多标签共享 <code>WKProcessPool</code>，默认仅保留当前页与最近 6 个后台页，按 LRU 休眠。</li>
      <li>休眠保存地址、滚动位置、可恢复历史与缩略图；加载或下载中的标签暂缓休眠。</li>
      <li>自研内核后台页释放 Canvas、图片、布局与 Display List 缓存；WASM Display List 支持分带渐进绘制。</li>
      <li>50 个内核演示标签稳定后为 7 个存活、43 个休眠，自检观察内存约 594 MB。</li>
      <li>发布 Windows x64 安装器与 macOS DMG。</li>
    </ul>
  </article>

  <article class="release-card">
    <div class="release-meta">
      <span class="release-version">1.1.0</span>
      <span class="release-date">2026-11-28</span>
    </div>
    <h2>Windows 安装包与起始页能力</h2>
    <ul>
      <li>提供单文件 Windows 安装包，首次启动按工作区居中，之后记忆窗口尺寸并适配换屏。</li>
      <li>新标签页支持真实网站图标、可增删快捷方式、书签栏与自动保存的“快记”便签。</li>
      <li>天气使用多源 IP 大致定位，支持重试与缓存；失败时回退北京。</li>
      <li>Canvas 内核增加分带渐进绘制、隐藏标签暂停、文字测量/SVG 路径缓存与滚动合帧。</li>
      <li>根据帧耗时、长任务与系统 CPU/可用内存自动切换高/均衡/低画质。</li>
    </ul>
  </article>
</div>

## 非版本变更说明

2026-12-04 的 M5 验证补充不改变版本号：WPT 43/63、P0 模块 37/57、站点矩阵 P0 18/20、全量 74/100、崩溃恢复 10/10、50 标签峰值 536.7 MB。完整数据与口径见 [`M5-REPORT.md`](https://github.com/ikkjz/aurora-kernel/blob/main/M5-REPORT.md)。

## 已知限制

- 自研内核尚未覆盖全部现代 Web 标准，不能当作 Chromium 级兼容性的生产浏览器内核。
- 真实网页的最终兼容性仍取决于系统 WebView 路径与具体站点。
- 休眠唤醒属于重新加载，不保留完整 DOM、表单输入、WASM 实例或页面脚本堆。
- 沙箱存储不等同于真实 HTTP Cookie，不能读取用户已有网站的登录态。
- iOS 提供的是未签名 IPA，侧载前需要自行重签。
- Windows 安装包需要 WebView2 Runtime；安装器会检测并尝试自动安装。