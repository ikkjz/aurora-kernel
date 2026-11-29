import puppeteer from 'puppeteer-core';
import { mkdirSync, writeFileSync } from 'node:fs';

const base = process.env.AURORA_BASE_URL || 'http://127.0.0.1:8099';
const out = process.env.AURORA_BENCH_OUT || '/data/workspace/aurora-kernel-build/test-results';
mkdirSync(out, { recursive: true });
const browser = await puppeteer.launch({
  executablePath: process.env.CHROMIUM || '/usr/bin/chromium',
  headless: process.env.INSTABOX_HEADLESS === '1',
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu']
});

try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1100, height: 760 });
  await page.setRequestInterception(true);
  page.on('request', request => {
    if (request.url().startsWith(base)) return request.continue();
    return request.respond({ status: 503, contentType: 'application/json', body: '{}' });
  });
  await page.evaluateOnNewDocument(() => {
    window.__benchLongTasks = [];
    if ('PerformanceObserver' in window) {
      new PerformanceObserver(list => {
        for (const entry of list.getEntries()) window.__benchLongTasks.push(entry.duration);
      }).observe({ entryTypes: ['longtask'] });
    }
  });
  await page.goto(base + '/?page=typeset', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.AuroraApp?.engine?.layoutResult && AuroraApp.engine.docHeight > 0);
  await page.evaluate(() => AuroraApp.engine.whenPaintIdle());
  const initial = await page.evaluate(() => ({
    stats: AuroraApp.engine.getStats(),
    longTasks: window.__benchLongTasks.slice(),
    heapUsed: performance.memory?.usedJSHeapSize || null,
    heapLimit: performance.memory?.jsHeapSizeLimit || null
  }));
  const scroll = await page.evaluate(async () => {
    const engine = AuroraApp.engine;
    const canvas = engine.canvas;
    const samples = [];
    for (let i = 0; i < 30; i++) {
      const started = performance.now();
      canvas.dispatchEvent(new WheelEvent('wheel', {
        deltaY: 100, deltaX: 0, clientX: 500, clientY: 400, bubbles: true, cancelable: true
      }));
      await new Promise(requestAnimationFrame);
      samples.push(performance.now() - started);
    }
    samples.sort((a, b) => a - b);
    return {
      p50: samples[Math.floor(samples.length * 0.5)],
      p95: samples[Math.floor(samples.length * 0.95)],
      max: samples[samples.length - 1],
      scrollY: engine.scrollY,
      maxScrollY: engine.maxScrollY(),
      paintCount: engine._paintCount
    };
  });
  const report = {
    capturedAt: new Date().toISOString(),
    url: base + '/?page=typeset',
    initial,
    scroll,
    finalLongTasks: await page.evaluate(() => window.__benchLongTasks.slice()),
    finalHeapUsed: await page.evaluate(() => performance.memory?.usedJSHeapSize || null)
  };
  writeFileSync(out + '/bench.json', JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser.close();
}
