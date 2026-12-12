/* Aurora 内核 · 内置示例页面（全部由自研内核解析渲染） */
(function (global) {
  'use strict';

  const SHARED_HEAD = '<!DOCTYPE html><html><head><meta charset="utf-8"><title></title>';

  function page(title, css, body) {
    return SHARED_HEAD.replace('<title></title>', '<title>' + title + '</title>') +
      '<style>' + css + '</style></head><body>' + body + '</body></html>';
  }

  const BASE_CSS = [
    '* { box-sizing: border-box; }',
    'html { background: #f4f6fa; }',
    'body { margin: 0; padding: 0; background: linear-gradient(180deg, #f8f9fd 0, #f3f5fa 300px, #f4f6fa 100%); color: #1d1d1f;',
    '  font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Helvetica Neue", Arial, sans-serif; }',
    'a { color: inherit; text-decoration: none; }',
    '.wrap { width: 1000px; max-width: 100%; margin: 0 auto; padding: 0 40px; }',
    '.topbar { display: flex; align-items: center; justify-content: space-between; gap: 16px; padding: 18px 0; flex-wrap: nowrap; }',
    '.brand { display: flex; align-items: center; gap: 10px; font-size: 14px; font-weight: 700; letter-spacing: -0.01em; white-space: nowrap; flex: none; }',
    '.logo { width: 26px; height: 26px; border-radius: 8px; display: inline-block; flex: none;',
    '  background: linear-gradient(135deg, #5b8cff, #2f6fed 55%, #8a5cff); box-shadow: 0 6px 16px rgba(47,111,237,0.32); }',
    '.topnav { display: flex; gap: 2px; padding: 3px; border-radius: 12px; flex-wrap: nowrap;',
    '  background: rgba(255,255,255,0.78); border: 1px solid rgba(0,0,0,0.05); box-shadow: 0 6px 18px rgba(24,33,52,0.05); }',
    '.topnav a { padding: 6px 11px; border-radius: 9px; font-size: 12.5px; color: #6e6e73; white-space: nowrap; flex: none; }',
    '.topnav a:hover { background: rgba(0,0,0,0.05); color: #1d1d1f; }',
    '.topnav a.on { background: rgba(47,111,237,0.10); color: #2f6fed; font-weight: 600; }',
    '.pagehead { padding: 32px 0 8px; }',
    '.pagehead h1 { font-size: 40px; line-height: 1.15; letter-spacing: -0.03em; margin: 14px 0 12px; }',
    '.pagehead p { color: #6e6e73; font-size: 15px; line-height: 1.75; margin: 0; max-width: 700px; }',
    '.section { padding: 22px 0; }',
    '.section h2 { font-size: 20px; letter-spacing: -0.015em; margin: 0 0 14px; }',
    '.panel { background: #fff; border-radius: 18px; padding: 22px 24px; box-shadow: 0 14px 36px rgba(24,33,52,0.07); border: 1px solid rgba(0,0,0,0.05); }',
    '.muted { color: #6e6e73; }',
    '.tag { display: inline-block; padding: 5px 11px; border-radius: 999px; background: rgba(47,111,237,0.09); color: #2f6fed; font-size: 12px; font-weight: 600; letter-spacing: 0.02em; }',
    '.foot { padding: 30px 0 54px; color: #9aa1ad; font-size: 12px; }',
    '.divider { height: 1px; background: rgba(0,0,0,0.07); margin: 10px 0 0; }',
    '.chip-row { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 12px; }',
    '.chip { padding: 5px 11px; border-radius: 999px; background: rgba(47,111,237,0.08); color: #2f6fed; font-size: 11.5px; font-weight: 600; }',
    '@media (max-width: 820px) { .wrap { padding: 0 24px; } .topnav { display: none; } .pagehead h1 { font-size: 32px; } }'
  ].join('\n');

  function nav(active) {
    const items = [
      ['start', '概览'],
      ['typeset', 'Markdown'],
      ['flex', '弹性布局'],
      ['forms', '表单'],
      ['table', '表格'],
      ['lab', '特性实验室']
    ];
    let html = '<div class="topbar"><a class="brand" href="aurora://start"><i class="logo"></i>Aurora 内核</a><div class="topnav">';
    for (let i = 0; i < items.length; i++) {
      const cls = items[i][0] === active ? ' class="on"' : '';
      html += '<a href="aurora://' + items[i][0] + '"' + cls + '>' + items[i][1] + '</a>';
    }
    html += '</div></div>';
    return html;
  }

  /* ---------------- 起始页 ---------------- */

  const START_CSS = BASE_CSS + '\n' + [
    '.hero { position: relative; padding: 54px 0 12px; }',
    '.hero-orb { position: absolute; pointer-events: none; }',
    '.orb-a { right: 10px; top: 70px; width: 230px; height: 230px; border-radius: 115px;',
    '  background: radial-gradient(circle at 35% 30%, #c3d4ff, #6f8dff 42%, #2f6fed 74%, #6a4bff);',
    '  opacity: 0.55; box-shadow: 0 34px 90px rgba(47,111,237,0.38); }',
    '.orb-b { right: 190px; top: 250px; width: 96px; height: 96px; border-radius: 48px;',
    '  background: radial-gradient(circle at 40% 35%, #e6f7ff, #7ad9ff 55%, #4c8dff);',
    '  opacity: 0.42; }',
    '.pill { display: inline-block; padding: 5px 12px; border-radius: 999px; background: rgba(47,111,237,0.1);',
    '  color: #2f6fed; font-size: 12px; font-weight: 700; letter-spacing: 0.02em; }',
    'h1.hero-title { font-size: 58px; line-height: 1.06; letter-spacing: -0.04em; margin: 20px 0 18px; max-width: 760px; }',
    'h1.hero-title em { font-style: normal; color: #2f6fed; }',
    '.lede { font-size: 17.5px; line-height: 1.75; color: #6e6e73; max-width: 620px; margin: 0 0 26px; }',
    '.cta { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }',
    '.btn { display: inline-block; padding: 11px 20px; border-radius: 11px; font-size: 14px; font-weight: 600; }',
    '.btn.primary { color: #fff; background: linear-gradient(135deg, #2f6fed, #7a5cff); box-shadow: 0 12px 26px rgba(47,111,237,0.3); }',
    '.btn.primary:hover { opacity: 0.92; }',
    '.btn.ghost { color: #1d1d1f; background: rgba(0,0,0,0.055); }',
    '.btn.ghost:hover { background: rgba(0,0,0,0.1); }',
    '.metrics { display: flex; gap: 12px; margin: 42px 0 0; flex-wrap: wrap; }',
    '.metric { flex: 1 1 190px; background: #fff; border-radius: 15px; padding: 16px 18px;',
    '  box-shadow: 0 10px 28px rgba(24,33,52,0.06); border: 1px solid rgba(0,0,0,0.05); }',
    '.metric b { display: block; font-size: 23px; letter-spacing: -0.02em; }',
    '.metric span { font-size: 12px; color: #6e6e73; }',
    '.pipeline { display: flex; gap: 12px; flex-wrap: wrap; margin-top: 6px; }',
    '.step { flex: 1 1 160px; background: #fff; border-radius: 13px; padding: 16px; border: 1px solid rgba(0,0,0,0.05); }',
    '.step i { display: block; width: 27px; height: 27px; border-radius: 9px;',
    '  background: linear-gradient(135deg, rgba(47,111,237,0.14), rgba(122,92,255,0.14));',
    '  color: #2f6fed; font-style: normal; font-size: 11.5px; font-weight: 700; text-align: center; line-height: 27px; margin-bottom: 10px; }',
    '.step b { display: block; font-size: 13.5px; margin-bottom: 4px; }',
    '.step span { font-size: 12px; color: #6e6e73; line-height: 1.6; }',
    '.cards { display: flex; gap: 14px; flex-wrap: wrap; }',
    '.card { flex: 1 1 300px; background: #fff; border-radius: 17px; padding: 22px;',
    '  border: 1px solid rgba(0,0,0,0.05); box-shadow: 0 12px 30px rgba(24,33,52,0.06); }',
    '.card h3 { font-size: 16px; margin: 0 0 8px; letter-spacing: -0.01em; }',
    '.card p { font-size: 13px; line-height: 1.7; color: #6e6e73; margin: 0 0 14px; }',
    '.card a { font-size: 13px; color: #2f6fed; font-weight: 600; }',
    '.card a:hover { text-decoration: underline; }',
    '.footer-note { margin-top: 8px; font-size: 12px; color: #9aa1ad; }'
  ].join('\n');

  const START_BODY = '<div class="wrap">' + nav('start') +
      '<section class="hero">' +
        '<i class="hero-orb orb-a"></i><i class="hero-orb orb-b"></i>' +
        '<span class="pill">自研内核 · 纯手写实现</span>' +
        '<h1 class="hero-title">把网页拆开，<br>再用代码<em>拼回去</em>。</h1>' +
        '<p class="lede">Aurora 是一个从零实现的浏览器内核：自己完成 HTML 词法与树构建、CSS 选择器与层叠、盒模型与行内排版、弹性布局、绘制与交互。没有借助任何渲染框架。</p>' +
        '<div class="cta">' +
          '<a class="btn primary" href="aurora://typeset">看 Markdown 渲染</a>' +
          '<a class="btn ghost" href="aurora://lab">打开特性实验室</a>' +
        '</div>' +
        '<div class="metrics">' +
          '<div class="metric"><b>0</b><span>第三方渲染依赖</span></div>' +
          '<div class="metric"><b>6</b><span>核心流水线阶段</span></div>' +
          '<div class="metric"><b>Canvas</b><span>逐像素绘制</span></div>' +
          '<div class="metric"><b>Live</b><span>悬停 / 点击 / 输入</span></div>' +
        '</div>' +
      '</section>' +
      '<section class="section">' +
        '<h2>渲染流水线</h2>' +
        '<div class="pipeline">' +
          '<div class="step"><i>01</i><b>词法分析</b><span>扫描标签、属性、实体与注释，生成标记流。</span></div>' +
          '<div class="step"><i>02</i><b>树构建</b><span>处理隐式闭合、表格结构与自动补全，得到 DOM。</span></div>' +
          '<div class="step"><i>03</i><b>样式计算</b><span>选择器匹配、层叠排序、继承与单位换算。</span></div>' +
          '<div class="step"><i>04</i><b>布局</b><span>块盒、行内行盒、Flex、Grid、定位与滚动区域。</span></div>' +
          '<div class="step"><i>05</i><b>绘制</b><span>背景、渐变、圆角、阴影、文字与控件。</span></div>' +
          '<div class="step"><i>06</i><b>交互</b><span>命中测试、链接跳转、输入焦点与滚轮滚动。</span></div>' +
        '</div>' +
      '</section>' +
      '<section class="section">' +
        '<h2>内置示例</h2>' +
        '<div class="cards">' +
          '<div class="card"><h3>Markdown 渲染</h3><p>左侧 Markdown 源码，右侧内核渲染结果：标题、引用、代码块、任务列表与表格。</p><a href="aurora://typeset">打开 →</a></div>' +
          '<div class="card"><h3>弹性布局</h3><p>flex 主轴与交叉轴、换行、对齐、增长收缩以及嵌套弹性容器。</p><a href="aurora://flex">打开 →</a></div>' +
          '<div class="card"><h3>表单控件</h3><p>文本框、密码框、复选、单选、下拉与按钮，均可点击和输入。</p><a href="aurora://forms">打开 →</a></div>' +
          '<div class="card"><h3>表格</h3><p>表格列宽计算、单元格背景与边框，以及隔行变色。</p><a href="aurora://table">打开 →</a></div>' +
          '<div class="card"><h3>特性实验室</h3><p>渐变、阴影、圆角、滚动容器、绝对定位、媒体查询与 CSS 变量。</p><a href="aurora://lab">打开 →</a></div>' +
          '<div class="card"><h3>能力边界</h3><p>脚本在隐藏沙箱中执行；视频、音频与 Canvas 走原生层。无法完整渲染的页面会显示回退提示。</p><a href="aurora://lab">查看说明 →</a></div>' +
        '</div>' +
      '</section>' +
      '<div class="divider"></div>' +
      '<div class="foot">Aurora Engine · 由 HTML / CSS / Canvas 手写实现，运行在你的浏览器里。</div>' +
    '</div>';

  /* ---------------- Markdown 渲染页 ---------------- */

  const TYPESET_CSS = BASE_CSS + '\n' + [
    '.md-intro { display: flex; align-items: center; gap: 10px; margin: 20px 0 0; flex-wrap: wrap; }',
    '.md-intro .legend { font-size: 12.5px; color: #6e6e73; }',
    '.md-split { display: flex; gap: 16px; align-items: flex-start; margin-top: 14px; }',
    '.md-pane { flex: 1 1 0; min-width: 0; border-radius: 18px; overflow: hidden;',
    '  border: 1px solid rgba(0,0,0,0.07); box-shadow: 0 20px 48px rgba(24,33,52,0.09); }',
    '.md-source-pane { background: #12151d; border-color: rgba(255,255,255,0.08); }',
    '.md-render-pane { background: #fff; }',
    '.pane-head { display: flex; align-items: center; gap: 7px; padding: 12px 16px;',
    '  border-bottom: 1px solid rgba(0,0,0,0.06); }',
    '.md-source-pane .pane-head { border-bottom-color: rgba(255,255,255,0.08); }',
    '.pane-dot { width: 9px; height: 9px; border-radius: 5px; background: #ff5f57; }',
    '.pane-dot.y { background: #febc2e; } .pane-dot.g { background: #28c840; }',
    '.pane-name { margin-left: 7px; font-size: 11px; color: #8a8f98; letter-spacing: 0.03em;',
    '  font-family: "SF Mono", ui-monospace, Menlo, Consolas, monospace; }',
    '.pane-tag { margin-left: auto; font-size: 10.5px; color: #8a8f98; background: rgba(0,0,0,0.05);',
    '  padding: 3px 8px; border-radius: 999px; }',
    '.md-render-pane .pane-tag { color: #2f6fed; background: rgba(47,111,237,0.08); }',
    '.md-source { margin: 0; padding: 18px 20px 26px; color: #c7d0e2; font-size: 12px; line-height: 1.85;',
    '  font-family: "SF Mono", ui-monospace, Menlo, Consolas, monospace; white-space: pre; overflow: auto; max-height: 900px; }',
    '.src-head { color: #8ab4ff; font-weight: 600; }',
    '.src-mark { color: #d8b4fe; }',
    '.src-code { color: #9ae6b4; }',
    '.src-quote { color: #7f8ea8; }',
    '.src-comment { color: #6b7a99; }',
    '.md-body { padding: 26px 30px 34px; color: #24292f; font-size: 14.5px; line-height: 1.78; overflow: auto; }',
    '.md-body h1 { font-size: 30px; line-height: 1.2; letter-spacing: -0.03em; margin: 0 0 10px; }',
    '.md-meta { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; color: #6e6e73; font-size: 12px; margin: 0 0 20px; }',
    '.md-avatar { width: 22px; height: 22px; border-radius: 11px; background: linear-gradient(135deg, #5b8cff, #8a5cff); display: inline-block; }',
    '.md-body h2 { font-size: 20px; letter-spacing: -0.015em; margin: 28px 0 10px; padding-bottom: 7px;',
    '  border-bottom: 1px solid rgba(0,0,0,0.07); }',
    '.md-body p { margin: 0 0 14px; color: #3a3f47; }',
    '.md-body blockquote { margin: 0 0 18px; padding: 12px 16px; border-left: 3px solid #2f6fed;',
    '  background: rgba(47,111,237,0.06); border-radius: 0 10px 10px 0; color: #3a3f47; }',
    '.md-body strong { color: #1d1d1f; }',
    '.md-body a { color: #2f6fed; text-decoration: none; border-bottom: 1px solid rgba(47,111,237,0.3); }',
    '.md-body code { font-family: "SF Mono", ui-monospace, Menlo, Consolas, monospace; font-size: 12.5px; white-space: nowrap;',
    '  background: rgba(0,0,0,0.06); padding: 2px 5px; border-radius: 5px; color: #b3379c; }',
    '.md-body mark { background: #fff3b0; padding: 1px 4px; border-radius: 3px; }',
    '.md-body pre { margin: 0 0 16px; padding: 15px 17px; border-radius: 12px; background: #12151d;',
    '  color: #d9e0f0; font-size: 12.5px; line-height: 1.75; overflow: auto;',
    '  font-family: "SF Mono", ui-monospace, Menlo, Consolas, monospace; }',
    '.md-body pre code { background: transparent; padding: 0; color: inherit; font-size: 12.5px; }',
    '.tok-key { color: #c792ea; } .tok-fn { color: #82aaff; } .tok-str { color: #c3e88d; } .tok-com { color: #8b9ab8; }',
    '.md-body ul, .md-body ol { padding-left: 22px; margin: 0 0 14px; }',
    '.md-body li { margin: 4px 0; color: #3a3f47; }',
    '.md-task { display: flex; align-items: center; gap: 9px; padding: 3px 0; color: #3a3f47; }',
    '.md-task.done { color: #8a8f98; }',
    '.md-body table { width: 100%; border-collapse: collapse; font-size: 13px; margin: 4px 0 16px; }',
    '.md-body th { text-align: left; font-size: 11.5px; letter-spacing: 0.05em; text-transform: uppercase;',
    '  color: #8a8f98; padding: 8px 10px; border-bottom: 2px solid rgba(0,0,0,0.08); }',
    '.md-body td { padding: 8px 10px; border-bottom: 1px solid rgba(0,0,0,0.06); color: #3a3f47; }',
    '.md-body tr:last-child td { border-bottom: 0; }',
    '.md-body tbody tr:nth-child(even) { background: rgba(47,111,237,0.03); }',
    '.md-hr { height: 1px; border: 0; background: rgba(0,0,0,0.08); margin: 24px 0; }',
    '.md-foot { font-size: 11.5px; color: #9aa1ad; line-height: 1.7; }',
    '.md-status { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 10.5px; font-weight: 600;',
    '  background: rgba(52,199,89,0.12); color: #248a3d; }',
    '.pipeline { display: flex; gap: 10px; flex-wrap: wrap; margin-top: 8px; }',
    '.step { flex: 1 1 150px; background: #fff; border-radius: 13px; padding: 14px 16px; border: 1px solid rgba(0,0,0,0.05); }',
    '.step b { display: block; font-size: 13px; margin-bottom: 3px; }',
    '.step span { font-size: 11.5px; color: #6e6e73; line-height: 1.55; }',
    '@media (max-width: 880px) { .md-split { flex-direction: column; } .md-source { max-height: 280px; } }'
  ].join('\n');

  const MD_SOURCE = [
    '<span class="src-head"># Aurora 渲染内核</span>',
    '',
    '<span class="src-quote">&gt; 浏览器把文本变成像素，Aurora 把每一步都摊开。</span>',
    '',
    '## 为什么是 Markdown',
    '',
    'Markdown 是最朴素的文档格式：',
    '<span class="src-mark">**粗体**</span>、<span class="src-mark">*斜体*</span>、<span class="src-mark">~~删除线~~</span>、',
    '<span class="src-code">`行内代码`</span>、[链接](#)，以及 <span class="src-mark">---</span> 分隔线。',
    '渲染器需要把这些标记翻译成真正的排版规则。',
    '',
    '## 代码块',
    '',
    '<span class="src-code">def render(doc):</span>',
    '<span class="src-code">    for block in doc.blocks:</span>',
    '<span class="src-code">        paint(block)</span>',
    '',
    '## 任务列表',
    '',
    '- [x] 标题与段落',
    '- [x] 引用与代码',
    '- [ ] 脚注与目录',
    '',
    '## 表格',
    '',
    '| 能力 | 状态 | 耗时 |',
    '| --- | --- | --- |',
    '| 行盒排版 | 已完成 | 2.1 ms |',
    '| 中文断行 | 已完成 | 0.8 ms |',
    '',
    '## 列表',
    '',
    '1. 解析 Markdown',
    '2. 生成 HTML',
    '3. 交给内核排版',
    '',
    '<span class="src-comment"><!-- 全部由 Canvas 逐像素绘制 --></span>'
  ].join('\n');

  const TYPESET_BODY = '<div class="wrap">' + nav('typeset') +
    '<div class="pagehead">' +
      '<span class="tag">Markdown · 文本渲染</span>' +
      '<h1>一份 Markdown，两个世界</h1>' +
      '<p>左侧是 Markdown 源码，右侧是 Aurora 内核的渲染结果。标题、引用、代码块、任务列表与表格全部由内核解析、计算样式、生成行盒并逐字绘制到 Canvas。</p>' +
    '</div>' +
    '<div class="md-intro"><span class="legend">源码</span><span class="legend">→</span><span class="legend">DOM → 样式 → 布局 → 像素</span></div>' +
    '<div class="md-split">' +
      '<section class="md-pane md-source-pane">' +
        '<div class="pane-head"><i class="pane-dot"></i><i class="pane-dot y"></i><i class="pane-dot g"></i>' +
          '<span class="pane-name">readme.md</span><span class="pane-tag">源码</span></div>' +
        '<pre class="md-source">' + MD_SOURCE + '</pre>' +
      '</section>' +
      '<section class="md-pane md-render-pane">' +
        '<div class="pane-head"><i class="pane-dot"></i><i class="pane-dot y"></i><i class="pane-dot g"></i>' +
          '<span class="pane-name">render · canvas</span><span class="pane-tag">内核渲染</span></div>' +
        '<article class="md-body">' +
          '<h1>Aurora 渲染内核</h1>' +
          '<div class="md-meta"><i class="md-avatar"></i><span>Aurora 文档组</span><span>·</span><span>2026-12-06</span><span>·</span><span>约 3 分钟阅读</span></div>' +
          '<blockquote>浏览器把文本变成像素，Aurora 把每一步都摊开。</blockquote>' +
          '<h2>为什么是 Markdown</h2>' +
          '<p>Markdown 是最朴素的文档格式：<strong>粗体</strong>、<em>斜体</em>、<del>删除线</del>、<code>行内代码</code>、<a href="aurora://typeset">链接</a>，以及分隔线。渲染器需要把这些标记翻译成真正的排版规则——字号继承、行高、字重、换行、标点与中英文混排。</p>' +
          '<p>这段文字里还有 <mark>荧光标记</mark> 与 <u>下划线</u>；中文与 English words 混排时，换行逻辑会优先在空格与汉字边界处断开。</p>' +
          '<h2>代码块</h2>' +
          '<pre><span class="tok-key">def</span> <span class="tok-fn">render</span>(doc):' + '\n' +
            '    <span class="tok-key">for</span> block <span class="tok-key">in</span> doc.blocks:' + '\n' +
            '        <span class="tok-fn">paint</span>(block)  <span class="tok-com"># 逐像素绘制</span></pre>' +
          '<h2>任务列表</h2>' +
          '<div class="md-task done"><input type="checkbox" checked><span>标题与段落</span></div>' +
          '<div class="md-task done"><input type="checkbox" checked><span>引用与代码</span></div>' +
          '<div class="md-task"><input type="checkbox"><span>脚注与目录（点击复选框试试）</span></div>' +
          '<h2>表格</h2>' +
          '<table><thead><tr><th>能力</th><th>状态</th><th>耗时</th></tr></thead>' +
            '<tbody>' +
              '<tr><td>行盒排版</td><td><span class="md-status">已完成</span></td><td>2.1 ms</td></tr>' +
              '<tr><td>中文断行</td><td><span class="md-status">已完成</span></td><td>0.8 ms</td></tr>' +
            '</tbody></table>' +
          '<h2>列表</h2>' +
          '<ol><li>解析 Markdown</li><li>生成 HTML</li><li>交给内核排版</li></ol>' +
          '<ul><li>无序列表的圆点由内核在行盒外单独绘制</li><li>列表项支持多行文本与嵌套内容</li></ul>' +
          '<hr class="md-hr">' +
          '<p class="md-foot">脚注：以上内容没有使用浏览器原生渲染；画布上的每一个字形、每一条边框与每一块背景都由 Aurora 绘制。</p>' +
        '</article>' +
      '</section>' +
    '</div>' +
    '<div class="section">' +
      '<h2>从标记到像素</h2>' +
      '<div class="pipeline">' +
        '<div class="step"><b>解析标记</b><span>识别标题、引用、列表与代码块。</span></div>' +
        '<div class="step"><b>生成 DOM</b><span>树构建补全隐式结构。</span></div>' +
        '<div class="step"><b>级联样式</b><span>选择器匹配与继承。</span></div>' +
        '<div class="step"><b>行盒排版</b><span>断行、行高与基线对齐。</span></div>' +
        '<div class="step"><b>Canvas 绘制</b><span>逐字绘制、背景与边框。</span></div>' +
      '</div>' +
      '<div class="chip-row">' +
        '<span class="chip">heading</span><span class="chip">blockquote</span><span class="chip">inline code</span>' +
        '<span class="chip">code block</span><span class="chip">task list</span><span class="chip">table</span>' +
        '<span class="chip">CJK wrap</span><span class="chip">font fallback</span>' +
      '</div>' +
    '</div>' +
    '<div class="divider"></div><div class="foot">Aurora Engine · Markdown 与文本排版示例</div>' +
  '</div>';

  /* ---------------- Flex 页 ---------------- */

  const FLEX_CSS = BASE_CSS + '\n' + [
    '.demo { margin-bottom: 14px; }',
    '.strip { display: flex; gap: 10px; padding: 14px; background: #fff; border-radius: 15px;',
    '  border: 1px solid rgba(0,0,0,0.05); box-shadow: 0 10px 28px rgba(24,33,52,0.06); }',
    '.item { background: linear-gradient(135deg, #eaf0ff, #dbe6ff); border: 1px solid rgba(47,111,237,0.15);',
    '  border-radius: 10px; padding: 14px 16px; font-size: 13px; color: #2c4a9a; text-align: center; }',
    '.item.strong { background: linear-gradient(135deg, #2f6fed, #6a5cff); color: #fff; border: 0; }',
    '.grow-1 { flex: 1; }',
    '.grow-2 { flex: 2; }',
    '.grow-3 { flex: 3; }',
    '.justify { justify-content: center; }',
    '.between { justify-content: space-between; }',
    '.end { justify-content: flex-end; }',
    '.stretch { align-items: stretch; }',
    '.center-y { align-items: center; }',
    '.col { flex-direction: column; gap: 8px; }',
    '.tall { height: 76px; }',
    '.cards { display: flex; gap: 14px; flex-wrap: wrap; }',
    '.card { flex: 1 1 220px; background: #fff; border-radius: 15px; padding: 18px;',
    '  border: 1px solid rgba(0,0,0,0.05); box-shadow: 0 10px 26px rgba(24,33,52,0.05); }',
    '.card b { display: block; font-size: 14px; margin-bottom: 6px; }',
    '.card span { font-size: 12.5px; color: #6e6e73; line-height: 1.65; }',
    '.label { font-size: 12px; color: #8a8f98; margin: 0 0 8px; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; }'
  ].join('\n');

  const FLEX_BODY = '<div class="wrap">' + nav('flex') +
    '<div class="pagehead"><span class="tag">Flexbox</span><h1>弹性布局</h1>' +
    '<p>主轴方向、换行、增长与收缩、justify-content 与 align-items，都由内核自行计算。</p></div>' +
    '<div class="section">' +
      '<p class="label">flex: 1 / 2 / 3</p>' +
      '<div class="strip"><div class="item grow-1">flex: 1</div><div class="item grow-2 strong">flex: 2</div><div class="item grow-1">flex: 1</div></div>' +
      '<p class="label" style="margin-top:16px;">justify-content: center</p>' +
      '<div class="strip justify"><div class="item">A</div><div class="item">B</div><div class="item">C</div></div>' +
      '<p class="label" style="margin-top:16px;">justify-content: space-between</p>' +
      '<div class="strip between"><div class="item">A</div><div class="item">B</div><div class="item">C</div></div>' +
      '<p class="label" style="margin-top:16px;">align-items: center · height: 76px</p>' +
      '<div class="strip center-y tall"><div class="item">较矮</div><div class="item" style="padding:22px 16px;">较高</div><div class="item">较矮</div></div>' +
      '<p class="label" style="margin-top:16px;">flex-direction: column</p>' +
      '<div class="strip col"><div class="item">第一行</div><div class="item strong">第二行</div><div class="item">第三行</div></div>' +
      '<p class="label" style="margin-top:16px;">flex-wrap: wrap</p>' +
      '<div class="cards">' +
        '<div class="card"><b>换行计算</b><span>每一行单独分配剩余空间，行高由最高的项目决定。</span></div>' +
        '<div class="card"><b>固有宽度</b><span>flex-basis 为 auto 时使用内容的最大内容宽度作为基准。</span></div>' +
        '<div class="card"><b>增长收缩</b><span>按 flex-grow 与 flex-shrink 加权分配主轴剩余空间。</span></div>' +
        '<div class="card"><b>嵌套容器</b><span>弹性项目自身也可以是弹性容器，递归计算。</span></div>' +
      '</div>' +
    '</div>' +
    '<div class="divider"></div><div class="foot">Aurora Engine · Flexbox 示例</div>' +
  '</div>';

  /* ---------------- 表单页 ---------------- */

  const FORMS_CSS = BASE_CSS + '\n' + [
    '.form-grid { display: flex; gap: 14px; flex-wrap: wrap; }',
    '.field { flex: 1 1 300px; background: #fff; border-radius: 15px; padding: 18px 20px;',
    '  border: 1px solid rgba(0,0,0,0.05); box-shadow: 0 10px 26px rgba(24,33,52,0.05); }',
    '.field label { display: block; font-size: 12.5px; font-weight: 600; color: #3a3a3c; margin: 0 0 8px; }',
    'input[type=text], input[type=password], input[type=email], textarea, select {',
    '  width: 100%; border: 1px solid rgba(0,0,0,0.14); border-radius: 9px; padding: 8px 10px;',
    '  font-size: 14px; background: #fbfbfd; color: #1d1d1f; outline: none; }',
    'input[type=text]:focus, input[type=password]:focus, input[type=email]:focus, textarea:focus { border-color: #2f6fed; }',
    'textarea { height: 92px; }',
    '.checkline { display: flex; align-items: center; gap: 8px; margin: 0 0 10px; }',
    '.checkline label { margin: 0; font-weight: 400; font-size: 13.5px; }',
    '.btns { display: flex; gap: 10px; flex-wrap: wrap; margin-top: 4px; }',
    'button, input[type=submit], input[type=button] { border: 0; border-radius: 9px; padding: 9px 18px;',
    '  font-size: 13.5px; font-weight: 600; background: rgba(0,0,0,0.06); color: #1d1d1f; }',
    'button.primary, input[type=submit] { background: linear-gradient(135deg, #2f6fed, #6a5cff); color: #fff;',
    '  box-shadow: 0 8px 20px rgba(47,111,237,0.25); }',
    '.note { font-size: 12px; color: #8a8f98; line-height: 1.7; margin-top: 16px; }',
    '.note code { font-family: ui-monospace, Menlo, monospace; background: rgba(0,0,0,0.06); padding: 1px 4px; border-radius: 4px; }'
  ].join('\n');

  const FORMS_BODY = '<div class="wrap">' + nav('forms') +
    '<div class="pagehead"><span class="tag">交互控件</span><h1>表单与焦点</h1>' +
    '<p>点击输入框获得焦点，直接用键盘输入；勾选框与单选框可以点击切换。所有焦点环与输入光标都由内核绘制。</p></div>' +
    '<div class="section"><div class="form-grid">' +
      '<div class="field"><label>用户名</label><input type="text" placeholder="输入你的名字" value="Aurora"></div>' +
      '<div class="field"><label>密码</label><input type="password" placeholder="••••••••" value="engine"></div>' +
      '<div class="field"><label>邮箱</label><input type="email" placeholder="you@example.com"></div>' +
      '<div class="field"><label>简介</label><textarea placeholder="写点什么…">这是一个由 Canvas 绘制的多行输入框。</textarea></div>' +
      '<div class="field"><label>选择城市</label><select><option>上海</option><option>北京</option><option>深圳</option><option>杭州</option></select></div>' +
      '<div class="field"><label>偏好</label>' +
        '<div class="checkline"><input type="checkbox" checked><label>接收更新通知</label></div>' +
        '<div class="checkline"><input type="checkbox"><label>加入内测计划</label></div>' +
        '<div class="checkline"><input type="radio" name="plan" checked><label>标准版</label></div>' +
        '<div class="checkline"><input type="radio" name="plan"><label>专业版</label></div>' +
        '<div class="btns"><button class="primary">保存设置</button><button>取消</button></div>' +
      '</div>' +
    '</div>' +
    '<p class="note">提示：按 <code>Tab</code> 可以在控件之间移动焦点，<code>Esc</code> 取消聚焦；复选框与单选框点击即可切换状态，输入框内支持退格、方向键与直接输入。</p>' +
    '</div>' +
    '<div class="divider"></div><div class="foot">Aurora Engine · 表单示例</div>' +
  '</div>';

  /* ---------------- 表格页 ---------------- */

  const TABLE_CSS = BASE_CSS + '\n' + [
    '.table-wrap { background: #fff; border-radius: 17px; padding: 8px 8px 4px;',
    '  box-shadow: 0 16px 36px rgba(24,33,52,0.08); border: 1px solid rgba(0,0,0,0.05); overflow: hidden; }',
    'table { width: 100%; border-collapse: collapse; font-size: 13.5px; }',
    'th { text-align: left; font-size: 11.5px; letter-spacing: 0.06em; text-transform: uppercase;',
    '  color: #8a8f98; padding: 12px 14px; border-bottom: 1px solid rgba(0,0,0,0.08); }',
    'td { padding: 12px 14px; border-bottom: 1px solid rgba(0,0,0,0.05); color: #3a3a3c; }',
    'tr:last-child td { border-bottom: 0; }',
    'tbody tr:nth-child(even) { background: rgba(47,111,237,0.035); }',
    '.status { display: inline-block; padding: 3px 9px; border-radius: 999px; font-size: 11px; font-weight: 600; }',
    '.ok { background: rgba(52,199,89,0.12); color: #248a3d; }',
    '.warn { background: rgba(255,149,0,0.14); color: #a35f00; }',
    '.cell-title { font-weight: 600; color: #1d1d1f; }',
    '.cell-sub { font-size: 11.5px; color: #9aa1ad; margin-top: 2px; }',
    '.summary { display: flex; gap: 12px; flex-wrap: wrap; margin-top: 16px; }',
    '.sum-card { flex: 1 1 160px; background: #fff; border-radius: 13px; padding: 14px 16px;',
    '  border: 1px solid rgba(0,0,0,0.05); }',
    '.sum-card b { display: block; font-size: 20px; }',
    '.sum-card span { font-size: 11.5px; color: #8a8f98; }'
  ].join('\n');

  const TABLE_BODY = '<div class="wrap">' + nav('table') +
    '<div class="pagehead"><span class="tag">表格布局</span><h1>表格</h1>' +
    '<p>列宽由单元格固有宽度计算，表格宽度、隔行背景与单元格边框均由内核自行排版。</p></div>' +
    '<div class="section">' +
      '<div class="table-wrap"><table>' +
        '<thead><tr><th>项目</th><th>阶段</th><th>渲染耗时</th><th>状态</th></tr></thead>' +
        '<tbody>' +
          '<tr><td><div class="cell-title">HTML 解析器</div><div class="cell-sub">Tokenizer + Tree Builder</div></td><td>已完成</td><td>0.6 ms</td><td><span class="status ok">通过</span></td></tr>' +
          '<tr><td><div class="cell-title">选择器引擎</div><div class="cell-sub">Specificity · Combinators</div></td><td>已完成</td><td>0.9 ms</td><td><span class="status ok">通过</span></td></tr>' +
          '<tr><td><div class="cell-title">行内排版</div><div class="cell-sub">Line Boxes · CJK Wrap</div></td><td>已完成</td><td>2.1 ms</td><td><span class="status ok">通过</span></td></tr>' +
          '<tr><td><div class="cell-title">弹性布局</div><div class="cell-sub">Grow · Shrink · Wrap</div></td><td>已完成</td><td>1.4 ms</td><td><span class="status ok">通过</span></td></tr>' +
          '<tr><td><div class="cell-title">网格布局</div><div class="cell-sub">CSS Grid · Auto-fill</div></td><td>已完成</td><td>1.8 ms</td><td><span class="status ok">通过</span></td></tr>' +
          '<tr><td><div class="cell-title">脚本执行</div><div class="cell-sub">Sandboxed Runtime</div></td><td>沙箱执行</td><td>—</td><td><span class="status ok">支持</span></td></tr>' +
        '</tbody>' +
      '</table></div>' +
      '<div class="summary">' +
        '<div class="sum-card"><b>6</b><span>已接入模块</span></div>' +
        '<div class="sum-card"><b>0</b><span>原生渲染依赖</span></div>' +
        '<div class="sum-card"><b>Canvas</b><span>绘制后端</span></div>' +
      '</div>' +
    '</div>' +
    '<div class="divider"></div><div class="foot">Aurora Engine · 表格示例</div>' +
  '</div>';

  /* ---------------- 特性实验室 ---------------- */

  const LAB_CSS = BASE_CSS + '\n' + [
    '.grid-two { display: flex; gap: 14px; flex-wrap: wrap; }',
    '.half { flex: 1 1 320px; }',
    '.grad-one { height: 110px; border-radius: 14px; background: linear-gradient(135deg, #2f6fed, #7a5cff 55%, #ff7ab8); }',
    '.grad-two { height: 110px; border-radius: 14px; background: linear-gradient(180deg, #0f172a, #1e3a8a 60%, #3b82f6); }',
    '.radial { height: 110px; border-radius: 14px; background: radial-gradient(circle at 30% 30%, #fff7d6, #ffb347 40%, #ff5f57); }',
    '.shadow-demo { height: 90px; border-radius: 14px; background: #fff; box-shadow: 0 18px 40px rgba(47,111,237,0.25); }',
    '.radius-demo { display: flex; gap: 10px; }',
    '.radius-demo div { width: 74px; height: 74px; background: #fff; border: 1px solid rgba(0,0,0,0.06); box-shadow: 0 6px 16px rgba(0,0,0,0.05); }',
    '.r1 { border-radius: 0; } .r2 { border-radius: 8px; } .r3 { border-radius: 16px; } .r4 { border-radius: 37px; }',
    '.scrollbox { height: 148px; overflow: auto; background: #fbfbfd; border-radius: 12px;',
    '  border: 1px solid rgba(0,0,0,0.08); padding: 12px 14px; }',
    '.scrollbox p { margin: 0 0 10px; font-size: 13.5px; line-height: 1.8; color: #3a3a3c; }',
    '.relative-stage { position: relative; height: 150px; background: #fff; border-radius: 14px;',
    '  border: 1px dashed rgba(47,111,237,0.35); }',
    '.badge-abs { position: absolute; right: 14px; top: 14px; padding: 6px 12px; border-radius: 999px;',
    '  background: #2f6fed; color: #fff; font-size: 11.5px; font-weight: 600; box-shadow: 0 8px 18px rgba(47,111,237,0.3); }',
    '.rel-box { position: relative; left: 18px; top: 18px; width: 150px; padding: 12px; border-radius: 10px;',
    '  background: #eef3ff; color: #2f6fed; font-size: 12.5px; }',
    '.vars { padding: 16px 18px; border-radius: 12px; background: var(--soft); color: var(--ink);',
    '  border: 1px solid var(--line); }',
    '.vars b { color: var(--accent); }',
    '.media-note { margin-top: 10px; font-size: 12.5px; color: #8a8f98; }',
    '@media (max-width: 700px) { .media-note { color: #c0392b; font-weight: 600; } .half { flex-basis: 100%; } }',
    '.legend { font-size: 12px; color: #8a8f98; margin: 0 0 8px; }',
    '.chip-row { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 10px; }',
    '.chip { padding: 5px 10px; border-radius: 999px; background: rgba(47,111,237,0.08); color: #2f6fed; font-size: 11.5px; }'
  ].join('\n');

  const LAB_BODY = '<div class="wrap">' + nav('lab') +
    '<div class="pagehead"><span class="tag">功能实验室</span><h1>特性实验室</h1>' +
    '<p>渐变、阴影、圆角、滚动容器、绝对定位与媒体查询。把视口宽度切到 768 或 430，可以看到响应式变化。</p></div>' +
    '<div class="section"><div class="grid-two">' +
      '<div class="half"><div class="panel"><p class="legend">线性渐变 & 径向渐变</p><div class="grad-one"></div><div style="height:10px;"></div><div class="grad-two"></div><div style="height:10px;"></div><div class="radial"></div></div></div>' +
      '<div class="half"><div class="panel"><p class="legend">阴影与圆角</p><div class="shadow-demo"></div><div style="height:14px;"></div><div class="radius-demo"><div class="r1"></div><div class="r2"></div><div class="r3"></div><div class="r4"></div></div></div></div>' +
      '<div class="half"><div class="panel"><p class="legend">滚动容器 overflow: auto</p><div class="scrollbox">' +
        '<p>这一段位于一个固定高度 148px 的滚动容器中。把鼠标移进来，用滚轮滚动，内核会找到最近的滚动容器并只滚动它。</p>' +
        '<p>滚动发生时不会重新布局，只是改变绘制偏移与命中测试坐标。</p>' +
        '<p>再往下还有内容——第 3 段。</p><p>第 4 段：滚动条由内核绘制。</p><p>第 5 段：到这里就到底了。</p>' +
      '</div></div></div>' +
      '<div class="half"><div class="panel"><p class="legend">绝对定位</p><div class="relative-stage"><div class="badge-abs">position: absolute</div><div class="rel-box">position: relative<br>left: 18px · top: 18px</div></div></div></div>' +
      '<div class="half"><div class="panel"><p class="legend">CSS 变量</p><div class="vars" style="--soft:#eef3ff; --ink:#1d1d1f; --line:rgba(47,111,237,0.2); --accent:#2f6fed;">' +
        '这个盒子的背景与描边来自 <b>var(--soft)</b> 与 <b>var(--line)</b>，强调色来自 <b>var(--accent)</b>。</div>' +
        '<div class="chip-row"><span class="chip">var()</span><span class="chip">border-radius</span><span class="chip">box-shadow</span><span class="chip">linear-gradient</span></div>' +
      '</div></div>' +
      '<div class="half"><div class="panel"><p class="legend">媒体查询</p>' +
        '<div class="vars">把工具栏上的视口切到 <b>768 px</b> 或 <b>430 px</b>，观察这一行文字与卡片宽度变化。</div>' +
        '<p class="media-note">当前视口大于 700px：两列布局。</p>' +
      '</div></div>' +
    '</div>' +
    '<p class="muted" style="font-size:12.5px; line-height:1.8; margin-top:18px;">已支持：CSS Grid（含 grid-template-areas、auto-fill、命名线）、伪元素（::before / ::after）、@font-face、声明式 Shadow DOM、站点脚本沙箱执行。伪类 :hover、:focus、:nth-child、:last-child 等同样支持。</p>' +
    '</div>' +
    '<div class="divider"></div><div class="foot">Aurora Engine · 特性实验室</div>' +
  '</div>';

  /* ---------------- 注册 ---------------- */

  const pages = {
    start: { title: 'Aurora · 自研浏览器内核', html: page('Aurora · 自研浏览器内核', START_CSS, START_BODY) },
    typeset: { title: 'Markdown 渲染 · Aurora 内核', html: page('Markdown 渲染 · Aurora 内核', TYPESET_CSS, TYPESET_BODY) },
    flex: { title: '弹性布局 · Aurora 内核', html: page('弹性布局 · Aurora 内核', FLEX_CSS, FLEX_BODY) },
    forms: { title: '表单 · Aurora 内核', html: page('表单 · Aurora 内核', FORMS_CSS, FORMS_BODY) },
    table: { title: '表格 · Aurora 内核', html: page('表格 · Aurora 内核', TABLE_CSS, TABLE_BODY) },
    lab: { title: '特性实验室 · Aurora 内核', html: page('特性实验室 · Aurora 内核', LAB_CSS, LAB_BODY) }
  };

  global.Aurora.Samples = {
    pages: pages,
    get: function (key) { return pages[key] || null; },
    list: function () {
      return Object.keys(pages).map(function (k) { return { key: k, title: pages[k].title }; });
    }
  };
})(window);