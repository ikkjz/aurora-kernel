(async function () {
  // M2 三真实站点旅程探针：滚动 → 可见链接激活 → 文本输入/表单搜索。
  // 运行器会把下方 CONFIG 的占位符替换为该站点的冻结配置（tests/sites/m2.json）。
  const CONFIG = __SITE_CONFIG__;
  const e = window.AuroraApp && AuroraApp.engine;
  const V = window.Aurora && Aurora.Visual;
  const checks = [];
  const pause = ms => new Promise(r => setTimeout(r, ms));
  function check(name, passed, details) {
    checks.push({ name: name, passed: !!passed, details: details });
    if (!passed) throw new Error(name + ': ' + JSON.stringify(details));
  }
  async function idle() {
    // 统一走 harness 的有界等待；超时必须进入失败结果，不能吞掉后伪装成页面稳定。
    await window.__auroraM2WaitForIdle();
    await pause(120);
  }

  const isEl = n => n && n.nodeType === 1;
  const textOf = n => n.nodeType === 3 ? (n.data || '') : (n.children || []).map(textOf).join('');
  function walk(node, visit) {
    if (!node) return;
    visit(node);
    for (const c of node.children || []) walk(c, visit);
  }
  function findEl(predicate) {
    let found = null;
    walk(e.doc, n => { if (!found && isEl(n) && predicate(n)) found = n; });
    return found;
  }
  function pageText() {
    return textOf(e.doc).replace(/\s+/g, ' ').toLowerCase();
  }
  function attrs(el) { return el.attributes || {}; }
  function resolveHref(el) {
    const raw = attrs(el).href;
    if (!raw) return '';
    try { return new URL(raw, e.url).href; } catch (err) { return raw; }
  }

  // 取元素可见矩形：优先盒矩形，行内元素回退到片段矩形（与 interaction-probe 一致）。
  function rectOf(el) {
    let r = el._box && V.rect(el._box, e);
    if (r && r.w > 2 && r.h > 2) return r;
    let found;
    (function walkBox(box) {
      for (const line of box.lines || []) for (const f of line.fragments) {
        if ((f.chain || []).some(b => b.element === el) || (f.node && f.node.parent === el)) found = V.fragmentRect(box, f, line, e);
      }
      for (const child of box.children) walkBox(child);
    })(e.layoutResult.rootBox);
    return found || r;
  }
  function hostPoint(r) {
    const canvas = e.canvas.getBoundingClientRect();
    return {
      x: (r.x + Math.min(r.w / 2, 12)) * canvas.width / e.viewport.width + canvas.left,
      y: (r.y + r.h / 2) * canvas.height / e.viewport.height + canvas.top
    };
  }
  async function clickRect(r) {
    const p = hostPoint(r);
    await AuroraM2Native.click(p.x, p.y);
    await idle();
  }

  async function runScroll() {
    const cfg = CONFIG.scroll || {};
    const docHeight = e.layoutResult.docHeight;
    const viewport = e.viewport.height;
    check('scroll page taller than viewport', docHeight > viewport + (cfg.minExtraHeight || 80), { docHeight: docHeight, viewport: viewport });
    const before = e.scrollY;
    e.scrollTo(Math.min(docHeight, before + (cfg.dy || 400)));
    await idle();
    check('page scrolled', e.scrollY > before, { before: before, after: e.scrollY });
    e.scrollTo(0);
    await idle();
  }

  async function runLink() {
    const cfg = CONFIG.link;
    if (!cfg) return;
    const wanted = (cfg.text || '').toLowerCase();
    const locate = () => findEl(n => n.tagName === 'a' && /^https?:/i.test(resolveHref(n))
      && (!cfg.hrefIncludes || resolveHref(n).includes(cfg.hrefIncludes))
      && (!wanted || textOf(n).toLowerCase().includes(wanted)));
    check('visible link exists', !!locate(), { text: cfg.text, hrefIncludes: cfg.hrefIncludes });
    e.scrollIntoView(locate());
    await idle();
    // 等待期间文档可能被脚本沙箱或迟到样式提交替换，按当前文档重新定位，避免旧引用无布局盒。
    const anchor = locate();
    check('link still present after idle', !!anchor, { hrefIncludes: cfg.hrefIncludes });
    const r = rectOf(anchor);
    check('link visible', r && r.w > 0 && r.h > 0 && r.y >= 0 && r.y < e.viewport.height, r);
    const before = e.url;
    await clickRect(r);
    check('link navigated', e.url !== before && e.url.includes(cfg.destinationUrlIncludes), { before: before, after: e.url });
    await AuroraM2Native.shell('back');
    const backDeadline = performance.now() + 5000;
    while (performance.now() < backDeadline && e.url !== before) { await pause(80); await idle(); }
    check('back restores link source', e.url === before, { expected: before, actual: e.url });
    await idle();
  }

  async function runSearch() {
    const cfg = CONFIG.form;
    const locate = () => findEl(n => n.tagName === 'input'
      && attrs(n).name === cfg.inputName
      && !/^hidden$/i.test(attrs(n).type || ''));
    const input = locate();
    check('search input exists', !!input, cfg.inputName);
    e.scrollIntoView(input);
    await idle();
    // 回退恢复等异步提交可能替换文档，必须用当前文档中的元素做命中与取值。
    const current = locate();
    check('search input still present after idle', !!current, cfg.inputName);
    const r = rectOf(current);
    check('search input visible', r && r.w > 0 && r.h > 0, r);
    await clickRect(r);
    for (let i = 0; i < cfg.value.length; i++) {
      await AuroraM2Native.key({ keyCode: 0, characters: cfg.value.charAt(i) });
      if (i % 3 === 2) await pause(20);
    }
    await idle();
    const typed = locate() || current;
    const value = typed._value != null ? typed._value : (attrs(typed).value || '');
    check('native text entry', value === cfg.value, { expected: cfg.value, actual: value });

    const beforeSubmit = e.url;
    await AuroraM2Native.key({ keyCode: 36, characters: '\r' });
    await idle();
    check('form submitted', e.url !== beforeSubmit && e._requestMethod === 'GET', { before: beforeSubmit, after: e.url });
    const url = e.url;
    const urlOk = (CONFIG.destination.urlIncludes || []).every(t => url.includes(t));
    check('search destination url', urlOk, { url: url, expected: CONFIG.destination.urlIncludes });
    const text = pageText();
    const textOk = (CONFIG.destination.textIncludes || []).every(t => text.includes(String(t).toLowerCase()));
    check('search destination content', textOk, { expected: CONFIG.destination.textIncludes });
  }

  try {
    check('custom renderer', !!e && !!e.doc && !e._fallbackUsed, { renderer: e && e.renderer });
    const initialText = pageText();
    const expectedOk = (CONFIG.expectedText || []).every(t => initialText.includes(String(t).toLowerCase()));
    check('expected visible content', expectedOk, { expected: CONFIG.expectedText });

    const scrollPhase = (CONFIG.scroll && CONFIG.scroll.phase) || 'home';
    const linkPhase = (CONFIG.link && CONFIG.link.phase) || 'home';
    if (scrollPhase === 'home') await runScroll();
    if (linkPhase === 'home') await runLink();

    await runSearch();

    if (scrollPhase === 'results') await runScroll();
    if (linkPhase === 'results') await runLink();

    check('stays on custom renderer', !e._fallbackUsed, { fallbackUsed: e._fallbackUsed });
    return {
      passed: checks.every(c => c.passed),
      checks: checks,
      site: CONFIG.id,
      finalURL: e.url,
      stats: e.getStats(),
      limitations: [
        'AppKit 事件为合成输入，不等同真实硬件输入或系统 IME。',
        '真实站点可达性随网络/第三方挑战变化；blocked 场景应按不可用记录，不能算作渲染成功。'
      ]
    };
  } catch (error) {
    checks.push({ name: 'scenario exception', passed: false, details: String(error && (error.stack || error)) });
    return {
      passed: false,
      checks: checks,
      site: CONFIG.id,
      finalURL: e && e.url,
      stats: e && e.getStats ? e.getStats() : null
    };
  }
})()
