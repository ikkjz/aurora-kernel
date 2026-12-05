/* Aurora 内核 · 合并失效：每帧只提交一次，缓存以显式版本号判定 */
(function (global) {
  'use strict';
  const LEVEL = { paint: 1, layout: 2, style: 3 };

  class Invalidation {
    constructor(engine) {
      this.engine = engine;
      this.level = 0;
      this.dirty = new Set();
      this.reasons = new Set();
      this.frame = null;
      this.timer = null;
      this.versions = { structure: 0, style: 0, geometry: 0, paint: 0, committed: 0 };
      this.counters = { stylePasses: 0, layoutPasses: 0, paintFrames: 0, wakeups: 0, visited: 0, reused: 0 };
    }

    request(kind, element, reason) {
      const e = this.engine;
      if (e._destroyed) return;
      this.level = Math.max(this.level, LEVEL[kind] || LEVEL.style);
      if (element) this.dirty.add(element);
      else if (kind === 'layout') this.fullLayout = true;
      if (reason) this.reasons.add(reason);
      if (this.frame != null || !e._active || e._dormant || e._suppressRefresh) return;
      // 让 whenIdle/测试空闲检测能看到“已排队但未冲刷”的失效（仅在确实会调度时置位）
      e._refreshScheduled = true;
      this.frame = requestAnimationFrame(() => {
        this.frame = null;
        if (this.timer != null) { clearTimeout(this.timer); this.timer = null; }
        this.counters.wakeups++;
        this.flush();
      });
      // 兜底：窗口被遮挡/切到后台时 rAF 可能被暂停甚至不触发，保证合并失效仍能提交
      this.timer = setTimeout(() => {
        this.timer = null;
        if (this.frame == null) return;
        cancelAnimationFrame(this.frame);
        this.frame = null;
        this.counters.wakeups++;
        this.flush();
      }, 50);
    }

    flush() {
      const e = this.engine;
      if (e._destroyed || e._dormant || !e._active || e._suppressRefresh) return;
      if (this.frame != null) cancelAnimationFrame(this.frame);
      if (this.timer != null) { clearTimeout(this.timer); this.timer = null; }
      this.frame = null;
      e._refreshScheduled = false;
      const level = this.level;
      const roots = this.fullLayout ? null : Array.from(this.dirty);
      this.level = 0;
      this.fullLayout = false;
      this.dirty.clear();
      this.lastReasons = Array.from(this.reasons);
      this.reasons.clear();
      if (level === LEVEL.style) e.refresh();
      else if (level === LEVEL.layout) e.relayout(roots);
      else if (level === LEVEL.paint) { e.paint(); e.paintOverlay(); }
    }

    bump(kind) {
      if (kind === 'structure') this.versions.structure++;
      if (kind === 'style') { this.versions.style++; this.counters.stylePasses++; }
      if (kind === 'geometry') { this.versions.geometry++; this.counters.layoutPasses++; }
      if (kind === 'paint') this.versions.paint++;
    }

    key() {
      const v = this.versions;
      return [v.structure, v.style, v.geometry, v.paint].join(':');
    }

    cancel(clear) {
      if (this.frame != null) cancelAnimationFrame(this.frame);
      if (this.timer != null) { clearTimeout(this.timer); this.timer = null; }
      this.frame = null;
      if (this.engine) this.engine._refreshScheduled = false;
      if (clear) {
        this.level = 0;
        this.dirty.clear();
        this.reasons.clear();
        this.fullLayout = false;
      }
    }
  }

  global.Aurora = global.Aurora || {};
  global.Aurora.Invalidation = Invalidation;
})(window);
