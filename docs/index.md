---
layout: home
title: Aurora · 自研浏览器与渲染内核
titleTemplate: false

hero:
  name: Aurora
  text: 把浏览器拆开给你看
  tagline: 从 HTML 解析、CSS 级联、盒树布局到 Canvas 绘制，Aurora 把浏览器的每一步拆成可阅读、可测量、可验证的代码。它既是一套跨平台浏览器外壳，也是一条完整的自研渲染流水线。
  image:
    src: /aurora-logo.png
    alt: Aurora 应用图标
  actions:
    - theme: brand
      text: 安装 Aurora
      link: /guide/install
    - theme: alt
      text: 架构总览
      link: /develop/architecture

features:
  - icon: 🧩
    title: 完整渲染流水线
    details: HTML → DOM → CSS → 盒树 → 布局 → Canvas，每一步都由项目自己的代码实现，而不是调用系统浏览器的黑盒接口。
    link: /develop/architecture
    linkText: 看架构
  - icon: ⚡
    title: JS 基线 + WASM 加速
    details: JavaScript 始终完整可运行；CSS 解析、选择器、布局与 Display List 可按模块下推到 C++/WASM，缺失时自动回退。
  - icon: 🖥️
    title: 三端原生外壳
    details: Windows 使用 WPF + WebView2，macOS 使用 AppKit + WKWebView，iOS 使用 UIKit + WKWebView，共享同一套 Web 外壳与内核。
  - icon: 🫧
    title: 液态玻璃外观
    details: 半透明毛玻璃、边缘高光、多层阴影与柔和圆角；内置跟随系统、浅色、深色、两套玻璃与极光主题。
  - icon: 🗂️
    title: 多标签休眠
    details: macOS 默认保留 7 个存活页面，按 LRU 休眠后台标签；内存告警时进一步收缩，切回时恢复地址与滚动位置。
  - icon: 🔒
    title: 本地优先的隐私
    details: 广告拦截、密码库与起始页数据保存在本机；密码使用 PBKDF2-SHA256 + AES-GCM 加密，5 分钟无操作自动锁定。
---

<section class="aurora-section aurora-section--tight">
  <StatsBand />
</section>

<section class="aurora-section">
  <div class="aurora-section-head">
    <span class="aurora-kicker">Rendering pipeline</span>
    <h2>一条页面，如何变成像素</h2>
    <p>点击任意阶段查看对应模块。Aurora 的加载流程并不神秘：它只是把通常藏在浏览器内部的动作，拆成可以单独阅读、单独测试的步骤。</p>
  </div>
  <PipelineFlow />
</section>

<section class="aurora-section">
  <div class="aurora-section-head">
    <span class="aurora-kicker">Two paths</span>
    <h2>两条渲染路径，一套外壳</h2>
    <p>常规网页可以交给系统 WebView，实验页面则进入 Aurora 自己的流水线。两条路径共享同一个浏览器外壳、设置与起始页。</p>
  </div>

  <div class="aurora-path-grid">
    <article class="aurora-path-card">
      <span class="aurora-path-tag">SYSTEM WEBVIEW</span>
      <h3>系统渲染路径</h3>
      <p>由 WKWebView 或 WebView2 负责渲染，保留完整的网站 JavaScript、Cookie、媒体播放与兼容性。需要完整兼容性时，这是更稳妥的路径。</p>
    </article>
    <article class="aurora-path-card">
      <span class="aurora-path-tag">AURORA KERNEL</span>
      <h3>自研渲染路径</h3>
      <p>HTML 解析、选择器匹配、样式级联、布局与 Canvas 绘制全部由 Aurora 完成。它用于内置演示、真实网页实验与渲染链路验证。</p>
    </article>
  </div>

  <div class="aurora-principles">
    <div class="aurora-principle">
      <strong>可读优先</strong>
      <span>注释以中文为主，模块边界清晰，优先让读者能从入口一路读到绘制。</span>
    </div>
    <div class="aurora-principle">
      <strong>失败就回退</strong>
      <span>WASM 缺失、ABI 不匹配或能力未就绪时回退 JavaScript，不输出半成品结果。</span>
    </div>
    <div class="aurora-principle">
      <strong>不做站点特判</strong>
      <span>兼容性问题优先在内核层解决，而不是为某个网站写一次性补丁。</span>
    </div>
  </div>

  <div class="aurora-boundary">
    <strong>项目边界</strong>
    <p>Aurora 的自研内核尚未覆盖全部现代 Web 标准，不能当作 Chromium 级兼容性的生产浏览器内核。真实网页的兼容性仍取决于具体站点与所选的渲染路径。</p>
  </div>
</section>

<section class="aurora-section">
  <div class="aurora-section-head">
    <span class="aurora-kicker">Platforms</span>
    <h2>三个平台，同一套内核</h2>
    <p>原生外壳负责窗口、标签、下载与系统集成；Web 外壳与渲染内核在各平台之间共享。</p>
  </div>
  <PlatformCards />
</section>

<section class="aurora-section">
  <ReleaseCta />
</section>