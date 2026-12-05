/* Aurora 内核 · 共享视觉树：顺序、平移、sticky、裁剪与命中（CSS 像素） */
(function (global) {
  'use strict';
  const Aurora = global.Aurora || (global.Aurora = {});

  function translateValue(value, base) {
    const raw = String(value == null ? '' : value).trim();
    const n = parseFloat(raw);
    return isFinite(n) ? (/%$/.test(raw) ? n * base / 100 : n) : 0;
  }
  function boxTranslate(box) {
    const t = box.style && box.style.translate;
    // 匿名块只负责格式化，不能重复施加元素的非继承变换。
    return t && !box.anonymous ? { x: translateValue(t.x, box.w), y: translateValue(t.y, box.h) } : { x: 0, y: 0 };
  }
  function fixed(box) { return !box.anonymous && (box.fixed || box.style && box.style.position === 'fixed'); }
  function chain(box) {
    const out = [];
    for (let p = box; p; p = p.parent) out.push(p);
    return out.reverse();
  }
  function inset(value, base, style, engine) {
    const raw = String(value == null ? 'auto' : value).trim();
    if (raw === 'auto') return null;
    return Aurora.Style.resolveLength(raw, {
      base: base, fontSize: style.fontSize || 16,
      rootFontSize: engine.rootFontSize || 16, viewport: engine.viewport
    });
  }

  function stickyOffset(box, engine) {
    if (box.anonymous || !box.style || box.style.position !== 'sticky') return { x: 0, y: 0 };
    let cb = box.parent;
    while (cb && cb.anonymous) cb = cb.parent;
    if (!cb) return { x: 0, y: 0 };
    const vp = engine.viewport || { width: 0, height: 0 };
    const result = { x: 0, y: 0 };
    ['x', 'y'].forEach(function (axis) {
      const vertical = axis === 'y';
      const start = vertical ? 'top' : 'left', end = vertical ? 'bottom' : 'right';
      const size = vertical ? 'h' : 'w', content = vertical ? 'contentH' : 'contentW';
      const origin = vertical ? 'contentY' : 'contentX', scroll = vertical ? 'scrollY' : 'scrollX';
      const overflow = vertical ? 'overflowY' : 'overflowX';
      let scroller = null;
      // hidden 也建立滚动视口；即使尚无溢出也应挡住更外层的 sticky 依赖。
      for (let p = box.parent; p; p = p.parent) {
        if (!p.anonymous && p.style && /^(auto|scroll|hidden)$/.test(p.style[overflow])) { scroller = p; break; }
        if (fixed(p)) break;
      }
      const a = inset(box.style[start], scroller ? scroller[content] : (vertical ? vp.height : vp.width), box.style, engine);
      const b = inset(box.style[end], scroller ? scroller[content] : (vertical ? vp.height : vp.width), box.style, engine);
      if (a == null && b == null) return;
      // 以当前父级视觉坐标计算阈值，支持嵌套滚动/祖先平移。
      const parentOffset = offset(box.parent, engine);
      const natural = box[axis] + parentOffset[axis] - (box.parent[scroll] || 0);
      let visibleStart = 0, visibleSize = vertical ? vp.height : vp.width;
      if (scroller) {
        const so = offset(scroller, engine);
        visibleStart = scroller[origin] + so[axis];
        visibleSize = scroller[content];
      }
      const co = offset(cb, engine);
      const cbStart = cb[origin] + co[axis] - (cb[scroll] || 0);
      const cbEnd = cbStart + Math.max(cb[content], cb[vertical ? 'scrollH' : 'scrollW'] || 0);
      let target = natural;
      if (b != null) target = Math.min(target, visibleStart + visibleSize - b - box[size]);
      if (a != null) target = Math.max(target, visibleStart + a);
      target = Math.max(cbStart, Math.min(Math.max(cbStart, cbEnd - box[size]), target));
      result[axis] = target - natural;
    });
    return result;
  }

  /* additive viewport displacement; border origin = {box.x+offset.x, box.y+offset.y}. */
  function offset(box, engine) {
    engine = engine || {};
    if (!box) return { x: -(engine.scrollX || 0), y: -(engine.scrollY || 0) };
    const ancestors = chain(box);
    let first = 0, inFixed = false;
    for (let i = 0; i < ancestors.length; i++) {
      if (fixed(ancestors[i])) { first = i; inFixed = true; }
    }
    const result = { x: inFixed ? 0 : -(engine.scrollX || 0), y: inFixed ? 0 : -(engine.scrollY || 0) };
    for (let i = first; i < ancestors.length; i++) {
      const current = ancestors[i];
      const tr = boxTranslate(current);
      result.x += tr.x; result.y += tr.y;
      if (!current.anonymous && current.style && current.style.position === 'sticky') {
        const s = stickyOffset(current, engine);
        result.x += s.x; result.y += s.y;
      }
      if (current !== box && !current.anonymous) {
        result.x -= current.scrollX || 0; result.y -= current.scrollY || 0;
      }
    }
    return result;
  }
  function contentOffset(box, engine) {
    const o = offset(box, engine);
    return { x: o.x - (box.scrollX || 0), y: o.y - (box.scrollY || 0) };
  }
  function rect(box, engine) {
    const o = offset(box, engine);
    return { x: box.x + o.x, y: box.y + o.y, w: box.w || 0, h: box.h || 0 };
  }
  function intersection(a, b) {
    if (!a) return b;
    if (!b) return a;
    const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
    return { x: x, y: y, w: Math.max(0, Math.min(a.x + a.w, b.x + b.w) - x), h: Math.max(0, Math.min(a.y + a.h, b.y + b.h) - y) };
  }
  function ownClip(box, engine) {
    const s = box.style || {};
    if (box.anonymous || (s.overflowX === 'visible' && s.overflowY === 'visible')) return null;
    const r = rect(box, engine), border = box.border || {};
    // 与 Canvas 矩形裁剪一致；支持子集以 padding-box 同时裁剪两轴。
    return { x: r.x + (border.left || 0), y: r.y + (border.top || 0),
      w: Math.max(0, r.w - (border.left || 0) - (border.right || 0)),
      h: Math.max(0, r.h - (border.top || 0) - (border.bottom || 0)) };
  }
  function clipFor(box, engine, includeSelf) {
    const ancestors = chain(box);
    let first = 0;
    for (let i = 0; i < ancestors.length; i++) if (fixed(ancestors[i])) first = i;
    let clip = null;
    const end = includeSelf === false ? ancestors.length - 1 : ancestors.length;
    for (let i = first; i < end; i++) clip = intersection(clip, ownClip(ancestors[i], engine));
    return clip;
  }
  function contains(r, x, y) { return !r || r.w > 0 && r.h > 0 && x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h; }
  function effectiveZ(box, cache) {
    if (cache && cache.has(box)) return cache.get(box);
    let z = 0;
    const s = box.style || {};
    if (!box.anonymous && /^(relative|absolute|fixed|sticky)$/.test(s.position) && s.zIndex != null && s.zIndex !== 'auto') {
      const n = parseInt(s.zIndex, 10);
      if (isFinite(n)) z = n;
    }
    for (let i = 0; box.children && i < box.children.length; i++) z = Math.max(z, effectiveZ(box.children[i], cache));
    if (cache) cache.set(box, z);
    return z;
  }
  function order(box, cache) {
    const normal = [], positioned = [];
    for (let i = 0; box.children && i < box.children.length; i++) {
      const child = box.children[i];
      if (!child.anonymous && /^(relative|absolute|fixed|sticky)$/.test(child.style && child.style.position)) positioned.push(child);
      else normal.push(child);
    }
    // ES2019 稳定排序，同 z-index 保留源顺序。不在盒上缓存，避免动画/复用时陈旧。
    positioned.sort(function (a, b) { return effectiveZ(a, cache) - effectiveZ(b, cache); });
    return { normal: normal, text: box.lines && box.type !== 'inline' ? box.lines : [], positioned: positioned };
  }
  function isVisuallyHidden(box) {
    const s = box.style || {};
    if (s.display === 'none' || box.type === 'br') return true;
    if (!box.element) return false;
    if (s.clip && /rect/i.test(s.clip)) {
      const nums = String(s.clip).match(/-?[\d.]+/g) || [];
      if (nums.length >= 4 && nums.every(function (n) { return Math.abs(parseFloat(n)) <= 1; })) return true;
    }
    if (s.clipPath && /inset\(\s*(50|100)%|circle\(\s*0|polygon\(\s*0(px|%)?\s+0/i.test(s.clipPath)) return true;
    return (box.w <= 1 || box.h <= 1) && (s.overflowX === 'hidden' || s.overflowY === 'hidden') && s.position !== 'static' && !box.anonymous;
  }
  function pointerEvents(box) { return !box.style || box.style.pointerEvents !== 'none'; }
  function fragmentElement(box, frag) {
    for (let i = (frag.chain || []).length - 1; i >= 0; i--) if (frag.chain[i].element) return frag.chain[i].element;
    return frag.node && frag.node.parent || box.element || box.pseudoOf || null;
  }
  function fragmentOffset(box, frag, engine) {
    // 行内片段由格式化容器绘制，但自己的 inline 祖先仍有视觉平移。
    const last = frag.chain && frag.chain[frag.chain.length - 1];
    return last ? offset(last, engine) : contentOffset(box, engine);
  }
  function fragmentRect(box, frag, line, engine) {
    const o = fragmentOffset(box, frag, engine);
    return { x: frag.x + o.x, y: frag.y - (frag.ascent || 0) + o.y,
      w: frag.w || 0, h: (frag.ascent || 0) + (frag.descent || 0) || line.height };
  }
  function hitTest(root, x, y, engine) {
    engine = engine || {};
    const vp = engine.viewport;
    if (vp && (x < 0 || y < 0 || x > vp.width || y > vp.height)) return null;
    const zCache = new Map();
    function visit(box) {
      if (!box || isVisuallyHidden(box)) return null;
      const sorted = order(box, zCache);
      // 不按祖先边界剔除子树：可见溢出和 fixed 后代可能在祖先裁剪之外。
      for (let i = sorted.positioned.length - 1; i >= 0; i--) {
        const hit = visit(sorted.positioned[i]);
        if (hit) return hit;
      }
      const visible = !box.style || box.style.visibility !== 'hidden';
      if (visible && contains(clipFor(box, engine), x, y)) {
        // 控件在行文字之后绘制。
        if (box.type === 'control' && box.element && pointerEvents(box) && contains(rect(box, engine), x, y)) return { element: box.element, box: box, frag: null };
        for (let li = sorted.text.length - 1; li >= 0; li--) {
          const line = sorted.text[li];
          for (let fi = line.fragments.length - 1; fi >= 0; fi--) {
            const frag = line.fragments[fi];
            if (frag.kind !== 'text' || frag.style && frag.style.visibility === 'hidden') continue;
            const element = fragmentElement(box, frag);
            const last = frag.chain && frag.chain[frag.chain.length - 1];
            if (element && pointerEvents({ style: element._style || frag.style }) && contains(clipFor(last || box, engine), x, y) && contains(fragmentRect(box, frag, line, engine), x, y)) {
              return { element: element, box: box, frag: frag };
            }
          }
        }
      }
      for (let i = sorted.normal.length - 1; i >= 0; i--) {
        const hit = visit(sorted.normal[i]);
        if (hit) return hit;
      }
      if (visible && box.element && box.type !== 'inline' && pointerEvents(box) && contains(clipFor(box, engine, false), x, y) && contains(rect(box, engine), x, y)) return { element: box.element, box: box, frag: null };
      return null;
    }
    return visit(root);
  }
  Aurora.Visual = {
    translateValue: translateValue, boxTranslate: boxTranslate, effectiveZ: effectiveZ,
    stickyOffset: stickyOffset, offset: offset, contentOffset: contentOffset, rect: rect,
    clipFor: clipFor, ownClip: ownClip, contains: contains, intersection: intersection,
    pointerEvents: pointerEvents, isVisuallyHidden: isVisuallyHidden, order: order,
    fragmentOffset: fragmentOffset, fragmentRect: fragmentRect, hitTest: hitTest
  };
})(typeof window !== 'undefined' ? window : globalThis);
