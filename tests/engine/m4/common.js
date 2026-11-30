/* M4 探针公共函数：由 tools/m4-native-test.py 拼接到各场景探针前，在内核宿主页中执行 */
const e = AuroraApp.engine;
const N = Aurora.NativePaint;
const V = Aurora.Visual;
const checks = [];
const evidence = {};
function check(name, passed, details) { checks.push({ name: name, passed: !!passed, details: details === undefined ? null : details }); }
const sleep = ms => new Promise(r => setTimeout(r, ms));
const byId = id => e.findElementById(id);

/** 等引擎空闲且原生侧包/重绘/解码计数稳定（图片解码、字体注册完成） */
async function settle(timeout) {
  const end = performance.now() + (timeout || 20000);
  await e.whenIdle(timeout || 20000);
  let last = '', stable = 0, m = null;
  while (performance.now() < end) {
    await sleep(200);
    m = await N.query('metrics');
    const key = [m.packets, m.rerenders, m.presented, m.imagePipeline.decodes, m.imagePipeline.fetches, m.webFonts].join();
    stable = key === last && !e._paintRAF ? stable + 1 : 0;
    last = key;
    if (stable >= 3) break;
  }
  return m;
}

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('snapshot decode failed'));
    img.src = url;
  });
}

/** 原生位图（PNG 快照）→ 合成到白底的 RGBA 像素 */
async function nativePixels() {
  const url = await N.query('snapshot');
  if (!url) throw new Error('no native frame');
  const img = await loadImage(url);
  const c = document.createElement('canvas');
  c.width = img.naturalWidth; c.height = img.naturalHeight;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(img, 0, 0);
  return ctx.getImageData(0, 0, c.width, c.height);
}

/** WebKit Canvas2D 参考帧：同一布局结果、同一绘制代码，只换绘制目标（不含跨源图片） */
function referencePixels(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
  Aurora.Paint.render(ctx, e.layoutResult, e);
  const out = document.createElement('canvas');
  out.width = w; out.height = h;
  const octx = out.getContext('2d');
  octx.fillStyle = '#fff'; octx.fillRect(0, 0, w, h);
  octx.drawImage(c, 0, 0);
  return octx.getImageData(0, 0, w, h);
}

/** 像素差：任一通道差 > threshold 计为不同；可限定到 CSS 区域 */
function compare(a, b, threshold, region) {
  if (a.width !== b.width || a.height !== b.height) return { sizeMismatch: true, ratio: 1 };
  const dpr = e.dpr || 1;
  const x0 = region ? Math.max(0, Math.floor(region.x * dpr)) : 0;
  const y0 = region ? Math.max(0, Math.floor(region.y * dpr)) : 0;
  const x1 = region ? Math.min(a.width, Math.ceil((region.x + region.w) * dpr)) : a.width;
  const y1 = region ? Math.min(a.height, Math.ceil((region.y + region.h) * dpr)) : a.height;
  let differ = 0, total = 0, maxDelta = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * a.width + x) * 4;
      const d = Math.max(Math.abs(a.data[i] - b.data[i]), Math.abs(a.data[i + 1] - b.data[i + 1]), Math.abs(a.data[i + 2] - b.data[i + 2]));
      if (d > maxDelta) maxDelta = d;
      if (d > threshold) differ++;
      total++;
    }
  }
  return { differ: differ, total: total, ratio: total ? differ / total : 0, maxDelta: maxDelta };
}

function rectOf(id) {
  const el = byId(id);
  if (!el || !el._box) return null;
  return V.rect(el._box, e);
}

/** 读取 CSS 坐标处像素（原生位图） */
function pixelAt(img, x, y) {
  const dpr = e.dpr || 1;
  const px = Math.min(img.width - 1, Math.max(0, Math.round(x * dpr)));
  const py = Math.min(img.height - 1, Math.max(0, Math.round(y * dpr)));
  const i = (py * img.width + px) * 4;
  return [img.data[i], img.data[i + 1], img.data[i + 2]];
}
function near(rgb, expected, tolerance) {
  return rgb.every((v, i) => Math.abs(v - expected[i]) <= (tolerance == null ? 6 : tolerance));
}

function percentile(values, p) {
  if (!values.length) return 0;
  const s = values.slice().sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.round((s.length - 1) * p))];
}

async function finish(extra) {
  const metrics = await N.query('metrics');
  evidence.nativeMetrics = metrics;
  evidence.engine = { nativeFailed: e._nativePaintFailed || null, dpr: e.dpr, viewport: e.viewport, url: e.url };
  check('native renderer active (no Canvas fallback)', N.enabled && !e._nativePaintFailed && metrics.packets > 0, evidence.engine);
  check('no rejected packets', metrics.rejected === 0, metrics.lastError);
  return Object.assign({ passed: checks.every(c => c.passed), checks: checks, evidence: evidence }, extra || {});
}
