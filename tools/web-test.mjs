import puppeteer from 'puppeteer-core';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const out = '/data/workspace/aurora-kernel-build/test-results';
mkdirSync(out, { recursive: true });
const report = { checks: [], errors: [], metrics: {} };
const check = (name, condition, detail = '') => {
  report.checks.push({ name, pass: !!condition, detail });
  if (!condition) throw new Error('FAIL ' + name + ': ' + detail);
};
const browser = await puppeteer.launch({
  executablePath: process.env.CHROMIUM || '/usr/bin/chromium',
  headless: process.env.INSTABOX_HEADLESS === '1',
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu']
});
const page = await browser.newPage();
await page.setViewport({ width: 1100, height: 760 });
page.on('pageerror', e => report.errors.push(e.stack || e.message));
const cdp = await page.createCDPSession();
await cdp.send('Network.enable');
await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
cdp.on('Runtime.exceptionThrown', event => report.errors.push(JSON.stringify(event.exceptionDetails)));
page.on('console', m => { if (m.type() === 'error' && !m.text().includes('net::') && !m.text().includes('Failed to load resource')) report.errors.push(m.text()); });

let faviconMode = 'ok';
let weatherMode = 'ok';
let pconlineMode = 'fail';
await page.setRequestInterception(true);
page.on('request', request => {
  const url = request.url();
  const respond = (status, body, type = 'application/json') => request.respond({ status, contentType: type, headers: { 'Access-Control-Allow-Origin': '*' }, body });
  if (url.endsWith('/favicon.ico')) {
    if (faviconMode === 'ok') return respond(200, '<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28"><rect width="28" height="28" fill="#4f6bed"/></svg>', 'image/svg+xml');
    if (faviconMode === 'fail') return respond(404, '', 'text/plain');
    return; // timeout: request is deliberately left pending
  }
  if (url.includes('ipapi.co/json')) {
    if (weatherMode === 'ok') return respond(200, JSON.stringify({ latitude: 30.28, longitude: 120.15, city: 'Hangzhou' }));
    if (weatherMode === 'timeout') return;
    return respond(503, '{}');
  }
  if (url.includes('whois.pconline.com.cn/ipJson.jsp')) {
    if (pconlineMode === 'ok') return respond(200, JSON.stringify({ lat: '30.28', lng: '120.15', city: '杭州', pro: '浙江' }));
    return respond(503, '{}');
  }
  if (/ipwho\.is|ipinfo\.io|useragentinfo/.test(url)) return respond(503, '{}');
  if (url.includes('api.open-meteo.com/v1/forecast')) return respond(200, JSON.stringify({ current: { temperature_2m: 21, relative_humidity_2m: 60, weather_code: 1 } }));
  if (url.includes('geocoding-api.open-meteo.com')) return respond(200, JSON.stringify({ results: [{ name: '杭州市', latitude: 30.27, longitude: 120.15 }] }));
  if (url.startsWith('http') && !url.startsWith('http://127.0.0.1:8099')) return respond(503, '{}');
  request.continue();
});

try {
  await page.goto('http://127.0.0.1:8099/index.html', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.shortcut-add');
  await new Promise(r => setTimeout(r, 600));
  check('default shortcuts', await page.$$eval('.shortcut-item', n => n.length) === 5);
  check('real favicons rendered', await page.$$eval('.shortcut-link img.favicon', n => n.length) === 5, await page.$eval('#shortcut-grid', n => n.innerHTML));
  check('empty bookmark bar hidden', await page.$eval('#bookmarkbar', n => n.hidden));

  await page.evaluate(() => localStorage.setItem('aurora3.recent', JSON.stringify([
    { url: 'https://recent.example/path', title: 'Recent Title', time: Date.now() }
  ])));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.recent-item img.favicon');
  const recentFavicon = await page.$eval('.recent-item img.favicon', n => n.src);
  check('recent favicon uses item URL', recentFavicon === 'https://recent.example/favicon.ico', recentFavicon);
  await page.evaluate(() => localStorage.removeItem('aurora3.recent'));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.shortcut-add');

  await page.click('.shortcut-add');
  await page.evaluate(() => {
    const inputs = document.querySelectorAll('#popover input');
    inputs[0].value = 'Example';
    inputs[1].value = 'https://example.com';
  });
  await page.click('#popover .btn.primary');
  await new Promise(r => setTimeout(r, 150));
  check('shortcut form saves', await page.evaluate(() => JSON.parse(localStorage.getItem('aurora3.shortcuts') || '[]').length === 6));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.shortcut-item');
  check('shortcut add persists', await page.$$eval('.shortcut-item', n => n.length) === 6);
  await page.hover('.shortcut-item:last-of-type');
  await page.click('.shortcut-item:last-of-type .remove-item');
  check('shortcut delete', await page.$$eval('.shortcut-item', n => n.length) === 5);

  await page.$eval('#quicknote', n => { n.value = 'persist this note'; n.dispatchEvent(new Event('input', { bubbles: true })); });
  await new Promise(r => setTimeout(r, 550));
  await page.reload({ waitUntil: 'domcontentloaded' });
  check('quick note persists', await page.$eval('#quicknote', n => n.value) === 'persist this note');

  faviconMode = 'fail';
  await page.evaluate(() => { localStorage.removeItem('aurora3.iconFail'); localStorage.removeItem('aurora3.shortcuts'); });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelectorAll('.shortcut-link img.favicon').length === 0);
  check('favicon 404 letter fallback', await page.$$eval('.shortcut-link .avatar', n => n.length) === 5);
  check('favicon failure cached', await page.evaluate(() => Object.keys(JSON.parse(localStorage.getItem('aurora3.iconFail') || '{}')).length === 5), await page.evaluate(() => localStorage.getItem('aurora3.iconFail')));

  faviconMode = 'timeout';
  await page.evaluate(() => localStorage.removeItem('aurora3.iconFail'));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelectorAll('.shortcut-link .avatar').length === 5, { timeout: 8000 });
  check('favicon timeout letter fallback', await page.$$eval('.shortcut-link .avatar', n => n.length) === 5);
  check('favicon timeout cached', await page.evaluate(() => Object.keys(JSON.parse(localStorage.getItem('aurora3.iconFail') || '{}')).length === 5));

  await page.evaluate(() => AuroraApp.openBuiltIn('typeset'));
  try {
    await page.waitForFunction(() => AuroraApp.engine.layoutResult && AuroraApp.engine.docHeight > 0, { timeout: 15000 });  } catch (error) {
    console.error('ENGINE DEBUG', await page.evaluate(() => ({ status: AuroraApp.engine.getStatus(), logs: AuroraApp.engine.logs.slice(-10) })));
    throw error;
  }
  const idle = await page.evaluate(async () => {
    const e = AuroraApp.engine;
    e.paintProgressive();
    const pending = !!e._paintRAF;
    await e.whenPaintIdle();
    return {
      pending,
      raf: e._paintRAF,
      resolvers: e._paintIdleResolvers.length,
      bands: e.stats.paintBands,
      count: e._paintCount
    };
  });
  report.metrics.paintIdle = idle;
  check('whenPaintIdle waits for final band', idle.pending && idle.raf === null && idle.resolvers === 0 && idle.bands >= 2, JSON.stringify(idle));
  const stats = await page.evaluate(() => AuroraApp.engine.getStats());
  report.metrics.typeset = stats;
  check('progressive paint uses multiple bands', stats.paintBands >= 2, JSON.stringify(stats));
  check('first band under 30ms', stats.paintFirstBandMs < 30, String(stats.paintFirstBandMs));
  const progressive = await page.screenshot({ path: out + '/typeset-progressive.png' });
  const syncHash = await page.evaluate(async () => {
    const e = AuroraApp.engine;
    Aurora.Paint.render(e.ctx, e.layoutResult, e);
    return true;
  });
  const full = await page.screenshot({ path: out + '/typeset-sync.png' });
  check('progressive equals synchronous paint', createHash('sha256').update(progressive).digest('hex') === createHash('sha256').update(full).digest('hex'));
  await page.keyboard.down('Control'); await page.keyboard.press('d'); await page.keyboard.up('Control');
  check('Ctrl+D creates bookmark', await page.evaluate(() => JSON.parse(localStorage.getItem('aurora3.bookmarks') || '[]').length === 1));
  check('bookmark bar visible', !(await page.$eval('#bookmarkbar', n => n.hidden)));

  const beforeHidden = await page.evaluate(() => { window._hiddenEngine = AuroraApp.engine; return AuroraApp.engine._paintCount; });
  await page.click('#btn-newtab');
  await new Promise(r => setTimeout(r, 700));
  const afterHidden = await page.evaluate(() => window._hiddenEngine._paintCount);
  check('hidden tab has zero paint growth', beforeHidden === afterHidden, `${beforeHidden} -> ${afterHidden}`);
  await page.click('.tab .tab-title');
  await new Promise(r => setTimeout(r, 100));

  const tiers = await page.evaluate(() => {
    const e = AuroraApp.engine;
    e.perf.manual = false;
    window.__auroraPerf = { cpu: 99, memAvailPct: 10, ts: Date.now() };
    e.perf.lastChange -= 6000;
    e.refresh();
    const low = e.perf.tier;
    window.__auroraPerf = { cpu: 0, memAvailPct: 80, ts: Date.now() };
    e.perf.stableSince -= 11000;
    e.perf.lastChange -= 6000;
    e.perf.sample({ frameMs: 16.7, boxes: 100 });
    return { low, upgraded: e.perf.tier, quality: e.perf.quality };
  });
  report.metrics.tiers = tiers;
  check('native pressure downgrades tier', tiers.low === 'low', JSON.stringify(tiers));
  check('stable samples upgrade tier', tiers.upgraded !== 'low', JSON.stringify(tiers));

  const longTaskRecovery = await page.evaluate(() => {
    const governor = new Aurora.Perf.Governor();
    governor.manual = false;
    governor.tier = 'low';
    governor.badSamples = 0;
    governor.frameEMA = 16.7;
    governor.lastChange = Date.now() - 6000;
    governor.stableSince = Date.now() - 11000;
    window.__auroraPerf = { cpu: 0, memAvailPct: 80, ts: Date.now() };
    governor.longTasks = 1;
    const pressured = governor.sample({ frameMs: 16.7, boxes: 100 });
    const remaining = governor.longTasks;
    const recovered = governor.sample({ frameMs: 16.7, boxes: 100 });
    return { pressured, remaining, recovered };
  });
  report.metrics.longTaskRecovery = longTaskRecovery;
  check('longTasks consumed by sample', longTaskRecovery.remaining === 0, JSON.stringify(longTaskRecovery));
  check('quality tier recovers after longTasks clear', longTaskRecovery.pressured === 'low' && longTaskRecovery.recovered === 'balanced', JSON.stringify(longTaskRecovery));

  const scroll = await page.evaluate(async () => {
    const e = AuroraApp.engine;
    const samples = [];
    for (let i = 0; i < 30; i++) {
      const t = performance.now();
      e.scrollTo(Math.min(e.maxScrollY(), e.scrollY + 100));
      await new Promise(requestAnimationFrame);
      samples.push(performance.now() - t);
    }
    samples.sort((a, b) => a - b);
    return { p95: samples[Math.floor(samples.length * .95)], scrollY: e.scrollY, max: e.maxScrollY(), longTasks: performance.getEntriesByType('longtask').length };
  });
  report.metrics.scroll = scroll;
  check('scroll moves 3000px or reaches end', scroll.scrollY >= Math.min(3000, scroll.max));
  check('scroll p95 under 50ms', scroll.p95 < 50, JSON.stringify(scroll));

  await page.evaluate(async () => {
    const blocks = Array.from({ length: 6 }, (_, i) => '<section style="height:320px;background:#fff;opacity:.92">band ' + i + '</section>').join('');
    await AuroraApp.engine.applyDocument('<!doctype html><style>html{background:linear-gradient(135deg,#123456,#abcdef)}body{margin:0}</style><body>' + blocks + '</body>', 'aurora://gradient-bands', { pushHistory: false });
    await AuroraApp.engine.whenPaintIdle();
  });
  const gradientClip = await page.evaluate(() => {
    const r = AuroraApp.engine.canvas.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  });
  const gradientProgressive = await page.screenshot({ path: out + '/gradient-progressive.png', clip: gradientClip });
  await page.evaluate(() => { const e = AuroraApp.engine; Aurora.Paint.render(e.ctx, e.layoutResult, e); });
  const gradientSync = await page.screenshot({ path: out + '/gradient-sync.png', clip: gradientClip });
  check('root gradient bands equal synchronous paint', createHash('sha256').update(gradientProgressive).digest('hex') === createHash('sha256').update(gradientSync).digest('hex'));

  const scrollbar = await page.evaluate(() => {
    const e = AuroraApp.engine;
    const calls = [];
    const original = CanvasRenderingContext2D.prototype.fillRect;
    CanvasRenderingContext2D.prototype.fillRect = function (x, y, w, h) {
      if (Math.abs(x - (e.viewport.width - 3)) < 0.01 && w === 3 && y === 0) calls.push({ x, y, w, h });
      return original.apply(this, arguments);
    };
    try { Aurora.Paint.render(e.ctx, e.layoutResult, e); } finally { CanvasRenderingContext2D.prototype.fillRect = original; }
    return { docHeight: e.layoutResult.docHeight, viewportHeight: e.viewport.height, calls };
  });
  report.metrics.scrollbar = scrollbar;
  check('long document scrollbar draws without ReferenceError', scrollbar.docHeight > scrollbar.viewportHeight + 1 && scrollbar.calls.length >= 2, JSON.stringify(scrollbar));

  const viewportPaint = await page.evaluate(async () => {
    const e = AuroraApp.engine;
    e.scrollTo(500);
    const oldHeight = e.viewport.height;
    const oldDocHeight = e.docHeight;
    const expected = Math.round((500 / Math.max(1, oldDocHeight || oldHeight)) * Math.max(0, oldDocHeight - (oldHeight - 120)));
    const seen = [];
    const original = Aurora.Paint.render;
    const before = e._paintCount;
    Aurora.Paint.render = function (ctx, layout, engine, opts) {
      seen.push({ scrollY: engine.scrollY, bandTop: opts && opts.bandTop, isLast: !!(opts && opts.isLast) });
      return original.apply(this, arguments);
    };
    try {
      e.setViewport(e.viewport.width, oldHeight - 120);
      await e.whenPaintIdle();
    } finally {
      Aurora.Paint.render = original;
    }
    return { expected, actual: e.scrollY, seen, bands: e.stats.paintBands, delta: e._paintCount - before };
  });
  report.metrics.viewportPaint = viewportPaint;
  check('viewport first band uses final scroll position', viewportPaint.seen.length > 0 && viewportPaint.seen[0].scrollY === viewportPaint.actual && viewportPaint.actual === viewportPaint.expected, JSON.stringify(viewportPaint));
  check('viewport resize paints each band once', viewportPaint.seen.length === viewportPaint.bands && viewportPaint.delta === viewportPaint.bands, JSON.stringify(viewportPaint));

  weatherMode = 'ok';
  await page.evaluate(() => { localStorage.clear(); location.href = '/index.html'; });
  await page.waitForFunction(() => document.querySelector('#weather span')?.textContent.includes('杭州'), { timeout: 15000 });
  check('weather IP success displays localized city', true);
  weatherMode = 'fail';
  await page.click('#weather');
  await page.waitForFunction(() => document.querySelector('#weather')?.classList.contains('failed'), { timeout: 15000 });
  check('weather total failure shows retry', (await page.$eval('#weather span', n => n.textContent)).includes('点击重试'));

  weatherMode = 'timeout';
  await page.click('#weather');
  await page.waitForFunction(() => document.querySelector('#weather')?.classList.contains('failed') && document.querySelector('#weather span')?.textContent.includes('点击重试'), { timeout: 15000 });
  check('weather timeout shows retry', true);

  weatherMode = 'fail';
  pconlineMode = 'ok';
  await page.evaluate(() => {
    window.__auroraNativeFetchResolve = function () {};
    localStorage.removeItem('aurora3.geo');
    localStorage.removeItem('aurora3.weather');
  });
  await page.click('#weather');
  await page.waitForFunction(() => !document.querySelector('#weather')?.classList.contains('failed') && document.querySelector('#weather span')?.textContent.includes('杭州'), { timeout: 15000 });
  const pconlineGeo = await page.evaluate(() => JSON.parse(localStorage.getItem('aurora3.geo') || 'null'));
  check('pconline string coordinates become numbers', pconlineGeo && pconlineGeo.source === 'pconline' && pconlineGeo.lat === 30.28 && pconlineGeo.lon === 120.15, JSON.stringify(pconlineGeo));

  check('no uncaught browser errors', report.errors.length === 0, report.errors.join('; '));
  writeFileSync(out + '/web-report.json', JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  report.failure = error.message;
  writeFileSync(out + '/web-report.json', JSON.stringify(report, null, 2));
  console.error(JSON.stringify(report, null, 2));
  throw error;
} finally {
  await browser.close();
}
