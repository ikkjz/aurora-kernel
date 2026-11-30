await settle();
const r = e.canvas.getBoundingClientRect();
const start = await N.query('metrics');
for (let i = 0; i < 160; i++) {
  e.canvas.dispatchEvent(new WheelEvent('wheel', { clientX: r.left + 300, clientY: r.top + 300, deltaY: 18, bubbles: true, cancelable: true }));
  await new Promise(requestAnimationFrame);
}
const m = await settle();
const count = m.presented - start.presented;
const intervals = m.presentIntervals.slice(-Math.max(0, count - 1)).map(function (s) { return s; });
const p50 = percentile(intervals, 0.5), p95 = percentile(intervals, 0.95), p99 = percentile(intervals, 0.99);
const dropped = intervals.filter(function (x) { return x > 25; }).length;
evidence.scroll = { frames: count, p50: p50, p95: p95, p99: p99, dropped: dropped, rasterP50: m.rasterP50, rasterP95: m.rasterP95,
  uploadP95: m.uploadP95, latencyP95: m.latencyP95, inputToPresentP95: m.inputToPresentP95, scrollY: e.scrollY,
  pixels: [m.pixelWidth, m.pixelHeight], renderer: m.renderer };
check('document scrolled', e.scrollY > 1500, e.scrollY);
check('presented frames during scroll', count >= 60, count);
check('steady scroll p95 present interval ≤ 16.7 ms (60 Hz target)', p95 > 0 && p95 <= 16.7, evidence.scroll);
check('no long stalls (p99 ≤ 50 ms)', p99 > 0 && p99 <= 50, evidence.scroll);
await N.saveSnapshot('scroll').catch(function () {});
return await finish();
