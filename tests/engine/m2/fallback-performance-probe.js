(async function () {
  const e = AuroraApp.engine;
  const checks = [];
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const percentile = (values, p) => values[Math.max(0, Math.ceil(values.length * p) - 1)];
  function check(name, passed, details) {
    // 性能探针记录全部样本和断言；单项失败不能吞掉后续基线证据。
    checks.push({ name: name, passed: !!passed, details: details });
  }
  async function idle() {
    await e.whenIdle(20000);
    await e.whenPaintIdle();
    await sleep(35);
    await e.whenIdle(20000);
  }
  try {
    const kernel = AuroraKernel.getState();
    check('complete JS fallback', e.backend === 'js' && e.wasmStatus === 'js-fallback'
      && !kernel.cssReady && !kernel.layoutReady && !kernel.paintReady, kernel);

    // 同一固定页面的同步 style/layout/绘制提交基线；不把 rAF 入队伪装成可见帧耗时。
    for (let i = 0; i < 5; i++) e.refresh();
    const refreshes = [];
    for (let i = 0; i < 30; i++) {
      const start = performance.now();
      e.refresh();
      refreshes.push(performance.now() - start);
    }
    await idle();
    const sortedRefresh = refreshes.slice().sort((a, b) => a - b);
    check('refresh baseline recorded', sortedRefresh.length === 30 && sortedRefresh.every(isFinite), {
      samples: sortedRefresh.length, p50: percentile(sortedRefresh, 0.5), p95: percentile(sortedRefresh, 0.95)
    });

    const input = e.findElementById('query');
    e.scrollIntoView(input);
    await idle();
    const r = Aurora.Visual.rect(input._box, e);
    const canvas = e.canvas.getBoundingClientRect();
    await AuroraM2Native.click((r.x + 8) * canvas.width / e.viewport.width + canvas.left,
      (r.y + r.h / 2) * canvas.height / e.viewport.height + canvas.top);
    await idle();
    for (const ch of 'warm') await AuroraM2Native.key({ keyCode: 0, characters: ch });
    await idle();

    const before = e.getStats().metrics;
    e._inputSamples = [];
    for (let i = 0; i < 105; i++) {
      await AuroraM2Native.key({ keyCode: 0, characters: 'x' });
      await idle();
    }
    const after = e.getStats().metrics;
    check('fallback editing has no style/layout', after.stylePasses === before.stylePasses
      && after.layoutPasses === before.layoutPasses, { before: before, after: after });
    const samples = e.getStats().inputSamples.slice(-100).sort((a, b) => a - b);
    check('100 committed editing samples', samples.length === 100, samples.length);
    const p95 = percentile(samples, 0.95);
    checks.push({ name: 'fallback editing p95 <=50ms', passed: p95 <= 50,
      details: { p95: p95, samples: samples.length, measurement: 'engine committed paint completion; not hardware presentation' } });
    return { passed: checks.every(c => c.passed), checks: checks,
      baseline: { mode: 'complete-js-fallback', refreshMs: sortedRefresh, editingP95: p95,
        metrics: after, wasm: kernel } };
  } catch (error) {
    checks.push({ name: 'scenario exception', passed: false, details: String(error && (error.stack || error)) });
    return { passed: false, checks: checks, stats: e.getStats() };
  }
})()
