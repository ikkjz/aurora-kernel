/* Aurora 内核 · 自适应绘制质量（只影响绘制，不影响布局与命中） */
(function (global) {
  'use strict';
  const TIERS = {
    high: { dpr: 2, bandHeight: 480, frameBudget: 8, shadows: true, gradients: true, fps: 60 },
    balanced: { dpr: 1.5, bandHeight: 360, frameBudget: 6, shadows: true, gradients: true, fps: 45 },
    low: { dpr: 1, bandHeight: 240, frameBudget: 4, shadows: false, gradients: false, fps: 30 }
  };

  class PerfGovernor {
    constructor() {
      this.tier = global.__auroraPerfTier;
      if (!TIERS[this.tier]) {
        const cores = navigator.hardwareConcurrency || 4;
        const memory = navigator.deviceMemory || 4;
        this.tier = cores <= 2 || memory <= 2 ? 'low' : cores <= 4 || memory <= 4 ? 'balanced' : 'high';
      }
      this.badSamples = 0;
      this.lastChange = Date.now();
      this.stableSince = Date.now();
      this.frameEMA = 16.7;
      this.longTasks = 0;
      this.manual = !!global.__auroraPerfTier;
      if (global.PerformanceObserver) {
        var self = this;
        const observer = new PerformanceObserver(function (list) {
          self.longTasks += list.getEntries().length;
        });
        try { observer.observe({ entryTypes: ['longtask'] }); } catch (e) { /* optional */ }
      }
    }

    get quality() { return TIERS[this.tier]; }

    bad(metrics, longTasks) {
      const native = global.__auroraPerf || {};
      return metrics.frameMs > 34 || (metrics.boxes || 0) > 6000 || longTasks > 0 ||
        native.cpu > 85 || native.memAvailPct < 12;
    }

    severe(metrics) {
      const native = global.__auroraPerf || {};
      return metrics.frameMs > 100 || native.cpu > 96 || native.memAvailPct < 5;
    }

    sample(metrics) {
      metrics = metrics || {};
      if (this.manual) return this.tier;
      const now = Date.now();
      this.frameEMA = this.frameEMA * 0.85 + Math.min(250, metrics.frameMs || 16.7) * 0.15;
      const ordered = ['low', 'balanced', 'high'];
      const index = ordered.indexOf(this.tier);
      const longTasks = this.longTasks;
      this.longTasks = 0;
      let pressure = this.bad({ frameMs: this.frameEMA, boxes: metrics.boxes }, longTasks);
      const native = global.__auroraPerf || {};
      pressure = pressure || (native.ts && now - native.ts < 10000 && this.bad({}, 0));
      if (this.severe({ frameMs: this.frameEMA, boxes: metrics.boxes }) || pressure) this.badSamples++;
      else this.badSamples = 0;
      if (index > 0 && (this.badSamples >= 3 || this.severe({ frameMs: this.frameEMA })) && now - this.lastChange >= 5000) {
        this.tier = ordered[index - 1];
        this.badSamples = 0;
        this.lastChange = now;
        this.stableSince = now;
      } else if (index < 2 && !pressure && now - this.stableSince >= 10000 && now - this.lastChange >= 5000) {
        this.tier = ordered[index + 1];
        this.lastChange = now;
        this.stableSince = now;
      }
      return this.tier;
    }

    resetLongTasks() { this.longTasks = 0; }
  }

  global.Aurora = global.Aurora || {};
  global.Aurora.Perf = { Governor: PerfGovernor, tiers: TIERS };
})(window);
