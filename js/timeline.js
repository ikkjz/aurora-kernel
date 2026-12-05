/* Aurora 内核 · 可注入时钟的声明式时间线（不创建定时器、不派发页面事件） */
(function (global) {
  'use strict';

  const Style = global.Aurora.Style;
  const SIDES = ['top', 'right', 'bottom', 'left'];
  const COLOR_KEYS = { color: 'color', 'background-color': 'backgroundColor', 'text-decoration-color': 'textDecorationColor' };
  const EASINGS = { ease: [.25, .1, .25, 1], 'ease-in': [.42, 0, 1, 1], 'ease-out': [0, 0, .58, 1], 'ease-in-out': [.42, 0, .58, 1] };
  const clamp = function (n, a, b) { return Math.min(b, Math.max(a, n)); };

  /** CSS 缓动；before 用于 steps 在延迟/反向边界的左极限。 */
  function ease(name, progress, before) {
    const t = clamp(progress, 0, 1);
    const key = String(name || 'ease').trim().toLowerCase();
    let m = key.match(/^steps\(\s*(\d+)\s*(?:,\s*(start|end|jump-start|jump-end|jump-none|jump-both)\s*)?\)$/);
    if (key === 'step-start') m = ['', '1', 'start'];
    if (key === 'step-end') m = ['', '1', 'end'];
    if (m) {
      const n = Number(m[1]);
      const pos = m[2] || 'end';
      if (n < 1 || (pos === 'jump-none' && n < 2)) return t;
      const start = pos === 'start' || pos === 'jump-start' || pos === 'jump-both';
      let step = Math.floor(t * n) + (start ? 1 : 0);
      if (before && Math.abs(t * n - Math.round(t * n)) < 1e-9) step--;
      const jumps = n + (pos === 'jump-both' ? 1 : pos === 'jump-none' ? -1 : 0);
      return clamp(step / jumps, 0, 1);
    }
    if (key === 'linear' || t === 0 || t === 1) return t;
    let pts = EASINGS[key];
    m = key.match(/^cubic-bezier\(([^)]+)\)$/);
    if (m) {
      const a = m[1].split(',').map(Number);
      if (a.length === 4 && a.every(isFinite) && a[0] >= 0 && a[0] <= 1 && a[2] >= 0 && a[2] <= 1) pts = a;
    }
    if (!pts) return t;
    function bez(a, b, u) { const v = 1 - u; return 3 * a * u * v * v + 3 * b * u * u * v + u * u * u; }
    // 二分求逆不会在导数为 0 的贝塞尔曲线附近发散。
    let lo = 0, hi = 1, u = t;
    for (let i = 0; i < 32; i++) {
      u = (lo + hi) / 2;
      if (bez(pts[0], pts[2], u) < t) lo = u; else hi = u;
    }
    return bez(pts[1], pts[3], u);
  }

  function color(value) {
    if (typeof value !== 'string') return null;
    let v = value.trim().toLowerCase();
    // normalizeColor 的命名色结果可能仍是十六进制，再归一化一次。
    for (let i = 0; i < 2 && !/^rgba?\(/.test(v); i++) v = Style.normalizeColor(v) || '';
    const m = v.match(/^rgba?\(([^)]+)\)$/);
    if (!m) return null;
    const c = m[1].split(/[\s,\/]+/).filter(Boolean).map(Number);
    if (c.length < 3 || c.some(function (n) { return !isFinite(n); })) return null;
    return [c[0], c[1], c[2], c[3] == null ? 1 : c[3]];
  }

  function length(value) {
    const m = String(value == null ? '' : value).trim().match(/^([+-]?(?:\d+\.?\d*|\.\d+))(px|%)?$/i);
    return m ? { value: Number(m[1]), unit: (m[2] || 'px').toLowerCase() } : null;
  }

  /** 数字、颜色（预乘 alpha）、同单位长度；不支持的值使用离散插值。 */
  function mix(a, b, p) {
    if (typeof a === 'number' && typeof b === 'number') return a + (b - a) * p;
    const ca = color(a), cb = color(b);
    if (ca && cb) {
      const alpha = clamp(ca[3] + (cb[3] - ca[3]) * p, 0, 1);
      const rgb = [0, 1, 2].map(function (i) {
        return alpha > 1e-9 ? Math.round(clamp((ca[i] * ca[3] * (1 - p) + cb[i] * cb[3] * p) / alpha, 0, 255)) : 0;
      });
      return 'rgba(' + rgb.join(',') + ',' + Math.round(alpha * 1000000) / 1000000 + ')';
    }
    const la = length(a), lb = length(b);
    if (la && lb && (la.unit === lb.unit || la.value === 0 || lb.value === 0)) {
      const unit = la.value === 0 ? lb.unit : la.unit;
      return (Math.round((la.value + (lb.value - la.value) * p) * 1000000) / 1000000) + unit;
    }
    return p < .5 ? a : b;
  }

  /** elapsed 为开始以来的毫秒（包含 delay）；不读取真实时钟。 */
  function sample(timing, elapsed, reducedMotion) {
    const duration = Math.max(0, Number(timing.duration) || 0);
    const requestedIterations = timing.iterations === Infinity ? Infinity : Math.max(0, timing.iterations == null ? 1 : Number(timing.iterations) || 0);
    const iterations = reducedMotion && requestedIterations === Infinity ? 1 : requestedIterations;
    const delay = Number(timing.delay) || 0;
    const total = duration === 0 ? 0 : duration * iterations;
    const fill = timing.fillMode || 'none';
    let local = elapsed - delay;
    // reduced-motion 策略：立即结束有限动画；无限动画冻结在第一轮终点，无帧唤醒。
    if (reducedMotion) local = total === Infinity ? duration : total;
    const phase = local < 0 ? 'before' : local >= total ? 'after' : 'active';
    let position;
    if (phase === 'before') position = 0;
    else if (phase === 'after') position = iterations === Infinity ? 1 : iterations;
    else position = duration ? local / duration : iterations;
    let iteration = Math.floor(position), progress = position - iteration;
    if (phase === 'after' && position > 0 && progress === 0) { iteration--; progress = 1; }
    const direction = timing.direction || 'normal';
    const reversed = direction === 'reverse' || direction === 'alternate' && iteration % 2 === 1 || direction === 'alternate-reverse' && iteration % 2 === 0;
    if (reversed) progress = 1 - progress;
    const applies = phase === 'active' || phase === 'before' && (fill === 'backwards' || fill === 'both') || phase === 'after' && (fill === 'forwards' || fill === 'both');
    return {
      phase: reducedMotion ? 'after' : phase,
      progress: progress, iteration: iteration, reversed: reversed,
      applies: reducedMotion ? fill === 'forwards' || fill === 'both' : applies,
      active: !reducedMotion && phase !== 'after' && timing.playState !== 'paused'
    };
  }

  function get(style, key) {
    const parts = key.split('.');
    let value = style;
    for (let i = 0; i < parts.length; i++) { if (value == null) return undefined; value = value[parts[i]]; }
    return value;
  }

  function set(style, key, value) {
    const parts = key.split('.');
    let target = style;
    for (let i = 0; i < parts.length - 1; i++) {
      // 避免修改与底层样式共享的 translate / border 对象。
      target[parts[i]] = Object.assign({}, target[parts[i]] || {});
      target = target[parts[i]];
    }
    target[parts[parts.length - 1]] = value;
  }

  function cssProperty(key) {
    if (key.indexOf('translate.') === 0) return 'transform';
    if (key.indexOf('border.') === 0) return 'border-' + key.split('.')[1] + '-color';
    return key.replace(/[A-Z]/g, function (c) { return '-' + c.toLowerCase(); });
  }

  function valuesFor(declarations, base, context) {
    const values = {};
    let easing = null;
    declarations.forEach(function (d) {
      if (d.important) return;
      const p = d.property;
      const v = Style.substituteVars(d.value, base._custom || {});
      if (p === 'animation-timing-function') { easing = v; return; }
      if (p === 'opacity') {
        const n = Number(v);
        if (isFinite(n)) values.opacity = clamp(n, 0, 1);
      } else if (COLOR_KEYS[p]) {
        const c = Style.normalizeColor(v, base.color);
        if (c) values[COLOR_KEYS[p]] = c;
      } else if (p === 'border-color' || /^border-(top|right|bottom|left)-color$/.test(p)) {
        const tokens = p === 'border-color' ? v.trim().split(/\s+(?![^()]*\))/) : [v];
        const sides = p === 'border-color' ? SIDES : [p.split('-')[1]];
        const expanded = [tokens[0], tokens[1] || tokens[0], tokens[2] || tokens[0], tokens[3] || tokens[1] || tokens[0]];
        sides.forEach(function (side, i) {
          const c = Style.normalizeColor(expanded[i] || tokens[0], base.color);
          if (c) values['border.' + side + '.color'] = c;
        });
      } else if (p === 'transform' || p === 'translate') {
        const tr = v === 'none' ? { x: '0px', y: '0px' } : p === 'transform' ? Style.parseTranslate(v) : (function () {
          const a = v.trim().split(/\s+/); return { x: a[0], y: a[1] || '0px' };
        })();
        if (tr) ['x', 'y'].forEach(function (axis) {
          const raw = tr[axis];
          if (/%$/.test(raw)) { if (isFinite(parseFloat(raw))) values['translate.' + axis] = raw; }
          else {
            const n = Style.resolveLength(raw, context);
            if (n != null && isFinite(n)) values['translate.' + axis] = n + 'px';
          }
        });
      }
    });
    return { values: values, easing: easing };
  }

  function buildTracks(rule, base, viewport, rootFontSize) {
    const byKey = new Map();
    const byOffset = new Map();
    const context = { fontSize: base.fontSize || 16, rootFontSize: rootFontSize || 16, viewport: viewport };
    (rule.keyframes || []).forEach(function (frame) {
      const parsed = valuesFor(frame.declarations, base, context);
      frame.offsets.forEach(function (offset) {
        let entry = byOffset.get(offset);
        if (!entry) { entry = { values: {}, easing: null }; byOffset.set(offset, entry); }
        Object.assign(entry.values, parsed.values);
        if (parsed.easing) entry.easing = parsed.easing;
      });
    });
    Array.from(byOffset.keys()).sort(function (a, b) { return a - b; }).forEach(function (offset) {
      const frame = byOffset.get(offset);
      for (const key in frame.values) {
        if (base._important && (base._important[cssProperty(key)] != null || key.indexOf('translate.') === 0 && base._important.translate != null)) continue;
        let track = byKey.get(key);
        if (!track) { track = []; byKey.set(key, track); }
        track.push({ offset: offset, value: frame.values[key], easing: frame.easing });
      }
    });
    byKey.forEach(function (track, key) {
      let underlying = get(base, key);
      if (key.indexOf('translate.') === 0 && underlying == null) underlying = '0px';
      if (key === 'textDecorationColor' && underlying == null) underlying = base.color;
      if (underlying == null) { byKey.delete(key); return; }
      if (track[0].offset !== 0) track.unshift({ offset: 0, value: underlying, easing: byOffset.get(0) && byOffset.get(0).easing });
      if (track[track.length - 1].offset !== 1) track.push({ offset: 1, value: underlying, easing: null });
    });
    return byKey;
  }

  function sampleTracks(tracks, timing, state) {
    const values = {};
    if (!state.applies) return values;
    tracks.forEach(function (frames, key) {
      const p = state.progress;
      let i = 0;
      while (i + 1 < frames.length - 1 && p >= frames[i + 1].offset) i++;
      const a = frames[i], b = frames[i + 1];
      const fraction = b.offset === a.offset ? 1 : (p - a.offset) / (b.offset - a.offset);
      const before = state.phase === 'before' && !state.reversed || state.phase === 'after' && state.reversed;
      const value = mix(a.value, b.value, ease(a.easing || timing.easing, fraction, before));
      values[key] = key === 'opacity' ? clamp(value, 0, 1) : value;
    });
    return values;
  }

  /**
   * Runtime(engine, {clock?, reducedMotion?})
   * sync 在完整样式重算后、布局前调用；tick 只写 el._style 的支持字段。
   * 返回 {active, layout:false, changed}。本模块没有 rAF，宿主管理可见帧。
   * CSS animation 覆盖普通值但不覆盖 !important；transition 最后采样则优先。
   */
  class Runtime {
    constructor(engine, options) {
      this.engine = engine || {};
      const opts = options || {};
      this.clock = opts.clock || function () { return global.performance.now(); };
      this.reducedMotion = opts.reducedMotion == null ? function () {
        return !!(global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches);
      } : opts.reducedMotion;
      this.records = new Map();
      this.doc = null;
      this.active = false;
      this.pausedAt = null;
      this._last = null;
      this._cancelled = new Map();
    }

    _now(now) {
      const n = now == null ? this.clock() : Number(now);
      const time = isFinite(n) ? n : this._last == null ? 0 : this._last;
      this._last = this._last == null ? time : Math.max(time, this._last);
      return this._last;
    }

    _restore(record) {
      const style = record.el._style;
      if (style !== record.style) return;
      for (const key in record.applied) set(style, key, get(record.base, key));
      if (record.translateOwned) style.translate = record.base.translate ? Object.assign({}, record.base.translate) : null;
      record.applied = {};
      record.translateOwned = false;
    }

    sync(doc, styleResult, sheets, now) {
      const t = this._now(now);
      if (this.doc !== doc) { this.reset(); this.doc = doc; this._last = t; }
      const viewport = styleResult && styleResult.viewport || this.engine.viewport || { width: 1200, height: 800 };
      const rules = styleResult && styleResult.keyframes || Style.collectKeyframes(sheets || [], viewport);
      const rootFontSize = doc && doc.documentElement && doc.documentElement._style ? doc.documentElement._style.fontSize : 16;
      const elements = styleResult && styleResult.animationElements || [];
      const next = new Map();
      for (let i = 0; i < elements.length; i++) {
        const el = elements[i], style = el._style;
        if (!style) continue;
        let hidden = false;
        for (let p = el; p && p.nodeType === 1; p = p.parent) if (p._style && p._style.display === 'none') { hidden = true; break; }
        if (hidden) continue;
        const previous = this.records.get(el);
        if (previous) this._restore(previous);
        // 只存动画可写字段的基础快照；计算样式和盒仍使用同一对象。
        const base = Object.assign({}, style, { translate: style.translate ? Object.assign({}, style.translate) : null });
        const record = { el: el, style: style, base: base, tracks: [], applied: {}, translateOwned: false };
        const used = new Set();
        const descriptors = style.animations || [];
        const cancelled = this._cancelled.get(el);
        if (cancelled) cancelled.forEach(function (key) {
          if (!descriptors.some(function (a, index) { return a.name + '\0' + index === key; })) cancelled.delete(key);
        });
        // 按 CSS 规则从列表末尾匹配同名旧动画，再恢复原来的合成顺序。
        for (let j = descriptors.length - 1; j >= 0; j--) {
          const timing = descriptors[j];
          const rule = rules.get(timing.name);
          if (!rule) continue;
          const cancelKey = timing.name + '\0' + j;
          if (cancelled && cancelled.has(cancelKey)) continue;
          let old = null;
          if (previous) for (let k = previous.tracks.length - 1; k >= 0; k--) {
            const candidate = previous.tracks[k];
            if (!used.has(k) && candidate.timing.name === timing.name) { old = candidate; used.add(k); break; }
          }
          const track = {
            timing: Object.assign({}, timing), curves: buildTracks(rule, base, viewport, rootFontSize),
            start: old ? old.start : this.pausedAt == null ? t : this.pausedAt,
            paused: old ? old.paused : null, frozen: old ? old.frozen : 0, cancelKey: cancelKey
          };
          if (timing.playState === 'paused' && track.paused == null) track.paused = this.pausedAt == null ? t : this.pausedAt;
          if (timing.playState !== 'paused' && track.paused != null) {
            track.frozen += (this.pausedAt == null ? t : this.pausedAt) - track.paused;
            track.paused = null;
          }
          record.tracks.unshift(track);
        }
        if (record.tracks.length) next.set(el, record);
      }
      this.records.forEach(function (record, el) { if (!next.has(el)) this._restore(record); }, this);
      this.records = next;
      // animation:none 后允许同名动画重新开始。
      this._cancelled.forEach(function (_, el) { if (elements.indexOf(el) === -1) this._cancelled.delete(el); }, this);
      return this.tick(t);
    }

    tick(now) {
      const t = this._now(now);
      const clock = this.pausedAt == null ? t : this.pausedAt;
      const reduced = typeof this.reducedMotion === 'function' ? !!this.reducedMotion() : !!this.reducedMotion;
      let changed = false, active = false;
      this.records.forEach(function (record) {
        const style = record.el._style;
        if (!style || style !== record.style) return;
        const values = {};
        record.tracks.forEach(function (track) {
          const elapsed = (track.paused == null ? clock : track.paused) - track.start - track.frozen;
          const state = sample(track.timing, elapsed, reduced);
          if (track.curves.size && state.active && this.pausedAt == null) active = true;
          Object.assign(values, sampleTracks(track.curves, track.timing, state));
        }, this);
        const all = new Set(Object.keys(record.applied).concat(Object.keys(values)));
        all.forEach(function (key) {
          const value = Object.prototype.hasOwnProperty.call(values, key) ? values[key] : get(record.base, key);
          if (get(style, key) !== value) { set(style, key, value); changed = true; }
        });
        const translateOwned = Object.keys(values).some(function (key) { return key.indexOf('translate.') === 0; });
        if (record.translateOwned && !translateOwned) {
          style.translate = record.base.translate ? Object.assign({}, record.base.translate) : null;
        }
        record.translateOwned = translateOwned;
        record.applied = values;
      }, this);
      this.active = active;
      return { active: active, layout: false, changed: changed };
    }

    hasActive() { return this.active; }

    pause(now) {
      const t = this._now(now);
      let result = { active: false, layout: false, changed: false };
      if (this.pausedAt == null) { result = this.tick(t); this.pausedAt = t; }
      this.active = false;
      result.active = false;
      return result;
    }

    resume(now) {
      const t = this._now(now);
      if (this.pausedAt != null) {
        const delta = t - this.pausedAt;
        this.records.forEach(function (r) { r.tracks.forEach(function (a) {
          a.start += delta;
          if (a.paused != null) a.paused += delta;
        }); });
        this.pausedAt = null;
      }
      return this.tick(t);
    }

    /** 取消指定元素/名称；不传元素取消全部。直到移除 CSS 声明或 reset 才能重启。 */
    cancel(el, name) {
      let changed = false;
      this.records.forEach(function (r, node) {
        if (el && node !== el) return;
        let keys = this._cancelled.get(node);
        if (!keys) { keys = new Set(); this._cancelled.set(node, keys); }
        r.tracks = r.tracks.filter(function (a) {
          if (name && a.timing.name !== name) return true;
          keys.add(a.cancelKey); changed = true; return false;
        });
      }, this);
      const result = this.tick(this._last);
      result.changed = result.changed || changed;
      return result;
    }

    /** 导航/销毁时调用；恢复基础值，释放文档引用与暂停状态。 */
    reset() {
      this.records.forEach(this._restore, this);
      this.records.clear(); this._cancelled.clear();
      this.doc = null; this.active = false; this.pausedAt = null; this._last = null;
    }
  }

  global.Aurora.Timeline = {
    Runtime: Runtime, ease: ease, mix: mix, sample: sample,
    buildTracks: buildTracks, sampleTracks: sampleTracks
  };
})(window);
