/* Aurora 内核 · 宿主文本适配器：原生选择/剪贴板/撤销与 IME，不连接网站 DOM */
(function (global) {
  'use strict';

  const Aurora = global.Aurora || (global.Aurora = {});

  function tag(el) { return el ? String(el.tagName || '').toLowerCase() : ''; }
  function attrs(el) { return el && el.attributes || {}; }
  function has(el, name) { return Object.prototype.hasOwnProperty.call(attrs(el), name); }
  function type(el) { return String(attrs(el).type || 'text').toLowerCase(); }
  function valueOf(el) {
    if (Aurora.Forms) return Aurora.Forms.textValue(el);
    return String(el._value != null ? el._value : attrs(el).value || '');
  }
  function clamp(value, low, high) { return Math.max(low, Math.min(high, Number(value) || 0)); }
  function editableControl(el) {
    if (!el || (tag(el) !== 'input' && tag(el) !== 'textarea')) return false;
    if (Aurora.Forms && Aurora.Forms.disabled(el)) return false;
    return tag(el) === 'textarea' || !/^(?:hidden|checkbox|radio|button|reset|submit|image|file|range|color)$/i.test(type(el));
  }
  function selection(input) {
    const length = String(input.value).length;
    return {
      start: clamp(input.selectionStart, 0, length),
      end: clamp(input.selectionEnd, 0, length),
      direction: input.selectionDirection || 'none'
    };
  }
  function selectionFor(el, caret) {
    const length = valueOf(el).length;
    const start = caret == null ? (el._selectionStart == null ? (el._caret == null ? length : el._caret) : el._selectionStart) : caret;
    const end = caret == null ? (el._selectionEnd == null ? start : el._selectionEnd) : caret;
    return { start: clamp(start, 0, length), end: clamp(end, 0, length), direction: el._selectionDirection || 'none' };
  }
  function clearComposition(el) {
    if (!el) return;
    el._composing = false;
    el._composition = null;
    el._compositionText = '';
    el._compositionStart = el._compositionEnd = null;
  }

  class Adapter {
    constructor(engine) {
      this.engine = engine;
      this.element = null;
      this.textarea = null;
      this._control = null;
      this._doc = null;
      this._docGen = null;
      this._destroyed = false;
      this._listeners = [];
      this._composition = null;
      this._detaching = false;
    }

    _valid(input) {
      const engine = this.engine;
      return !this._destroyed && !this._detaching && !!this._control && input === this.textarea &&
        !!engine && !engine._destroyed && !engine._dormant && engine._active !== false &&
        engine.doc === this._doc && engine.docGen === this._docGen;
    }

    _notify() {
      const engine = this.engine;
      if (!this._valid(this.textarea)) return;
      engine.caretVisible = true;
      // 由引擎统一分类失效；适配器不触发全量样式/布局，也绝不记录文本值。
      if (typeof engine.controlEdited === 'function') engine.controlEdited(this._control);
    }

    _listen(target, name, listener) {
      target.addEventListener(name, listener);
      this._listeners.push({ target: target, name: name, listener: listener });
    }

    _writeSelection(input, range) {
      if (!input || typeof input.setSelectionRange !== 'function') return;
      input.setSelectionRange(range.start, range.end, range.direction || 'none');
    }

    _sync(input) {
      if (!this._valid(input)) return false;
      if (this._composition) return this._syncCompositionPreview(input);
      const el = this._control;
      // readonly 仍可选择/复制，但输入、剪切与撤销不得改写持久值。
      let value = String(input.value).replace(/\r\n?/g, '\n');
      if (tag(el) === 'input') value = value.replace(/\n/g, '');
      if (has(el, 'readonly')) value = valueOf(el);
      if (input.value !== value) {
        const range = selection(input);
        input.value = value;
        this._writeSelection(input, { start: clamp(range.start, 0, value.length), end: clamp(range.end, 0, value.length), direction: range.direction });
      }
      const range = selection(input);
      const changed = el._value !== value || el._selectionStart !== range.start ||
        el._selectionEnd !== range.end || el._selectionDirection !== range.direction;
      el._value = value;
      el._selectionStart = range.start;
      el._selectionEnd = range.end;
      el._selectionDirection = range.direction;
      el._caret = range.direction === 'backward' ? range.start : range.end;
      if (this._composition) {
        el._compositionStart = this._composition.start;
        el._compositionEnd = range.end;
        el._composition = { start: this._composition.start, end: range.end, text: el._compositionText || '' };
      }
      el._textScrollX = Number(input.scrollLeft) || 0;
      el._textScrollY = Number(input.scrollTop) || 0;
      if (changed) this._notify();
      return changed;
    }

    _syncCompositionPreview(input) {
      if (!this._valid(input) || !this._composition) return false;
      const el = this._control;
      const value = String(input.value).replace(/\r\n?/g, '\n');
      const range = selection(input);
      // 组合中的 textarea 内容是候选词预览，只保存在适配器状态；
      // 等 compositionend 再一次性写入引擎，避免 input + compositionend 双提交。
      el._compositionStart = this._composition.start;
      el._compositionEnd = range.end;
      el._compositionValue = value;
      el._composition = { start: this._composition.start, end: range.end, text: el._compositionText || '' };
      return true;
    }

    _cancelComposition(notify) {
      const saved = this._composition;
      const el = this._control;
      this._composition = null;
      if (!el) return;
      if (saved) {
        el._value = saved.value;
        el._selectionStart = saved.start;
        el._selectionEnd = saved.end;
        el._selectionDirection = saved.direction;
        el._caret = saved.direction === 'backward' ? saved.start : saved.end;
      }
      clearComposition(el);
      if (saved && notify) this._notify();
    }

    _makeInput(el) {
      const doc = this.engine.canvas && this.engine.canvas.ownerDocument || global.document;
      if (!doc || !doc.createElement) return null;
      const input = doc.createElement('textarea');
      // 必须是可聚焦的宿主编辑器：display:none/visibility:hidden 会破坏 IME 候选窗。
      input.setAttribute('data-aurora-text-input', '');
      input.setAttribute('aria-label', type(el) === 'password' ? '密码输入' : '页面文本输入');
      input.setAttribute('autocomplete', 'off');
      input.setAttribute('autocorrect', 'off');
      input.setAttribute('autocapitalize', 'off');
      input.setAttribute('spellcheck', 'false');
      input.setAttribute('wrap', 'off');
      input.tabIndex = -1;
      input.readOnly = has(el, 'readonly');
      const max = Number(attrs(el).maxlength);
      if (has(el, 'maxlength') && Number.isInteger(max) && max >= 0) input.maxLength = max;
      const mode = attrs(el).inputmode || ({ tel: 'tel', email: 'email', url: 'url', number: 'decimal', search: 'search' })[type(el)];
      if (mode) input.setAttribute('inputmode', mode);
      input.style.cssText = 'position:fixed;left:0;top:0;z-index:2147483646;' +
        'display:block;visibility:visible;opacity:0.001;pointer-events:none;resize:none;' +
        'border:0;outline:0;margin:0;padding:0;min-width:1px;min-height:1px;' +
        'box-sizing:content-box;overflow:hidden;white-space:pre;background:transparent;' +
        'color:transparent;caret-color:transparent;text-shadow:none;';
      // 密码即使在宿主控件意外被检查/截图时也不显示原文；不设置 value 属性。
      if (type(el) === 'password') input.style.webkitTextSecurity = 'disc';
      input.value = valueOf(el);
      const parent = doc.body || doc.documentElement;
      if (!parent) return null;
      parent.appendChild(input);
      this._listen(input, 'beforeinput', (event) => {
        if (!this._valid(input)) return;
        event.stopPropagation();
        if (has(el, 'readonly')) event.preventDefault();
        else if (tag(el) === 'input' && /^(insertLineBreak|insertParagraph)$/.test(event.inputType || '')) event.preventDefault();
      });
      this._listen(input, 'input', (event) => {
        event.stopPropagation();
        if (this._composition) this._syncCompositionPreview(input);
        else this._sync(input);
      });
      this._listen(input, 'keydown', (event) => this._keyDown(event, input));
      ['keyup', 'select', 'pointerup'].forEach((name) => {
        this._listen(input, name, (event) => {
          event.stopPropagation();
          this._sync(input);
        });
      });
      this._listen(doc, 'selectionchange', () => {
        if (doc.activeElement === input) this._sync(input);
      });
      this._listen(input, 'scroll', () => {
        if (!this._valid(input)) return;
        el._textScrollX = Number(input.scrollLeft) || 0;
        el._textScrollY = Number(input.scrollTop) || 0;
        this._notify();
      });
      this._listen(input, 'compositionstart', (event) => {
        event.stopPropagation();
        if (!this._valid(input) || has(el, 'readonly')) return;
        const range = selection(input);
        this._composition = { value: valueOf(el), start: range.start, end: range.end, direction: range.direction };
        el._composing = true;
        el._compositionText = '';
        el._compositionStart = range.start;
        el._compositionEnd = range.end;
        el._composition = { start: range.start, end: range.end, text: '' };
        this._notify();
      });
      this._listen(input, 'compositionupdate', (event) => {
        event.stopPropagation();
        if (!this._valid(input) || !this._composition) return;
        el._compositionText = String(event.data || '');
        if (el._composition) el._composition.text = el._compositionText;
      });
      this._listen(input, 'compositionend', (event) => {
        event.stopPropagation();
        if (!this._valid(input) || !this._composition) return;
        // 先解除组合标志，再同步一次最终原生值；不拼接 event.data，避免双重提交。
        const canceled = event.data === '';
        const saved = this._composition;
        this._composition = null;
        if (canceled) {
          this._control._value = saved.value;
          this._control._selectionStart = saved.start;
          this._control._selectionEnd = saved.end;
          this._control._caret = saved.direction === 'backward' ? saved.start : saved.end;
          clearComposition(this._control);
          input.value = saved.value;
          this._writeSelection(input, { start: saved.start, end: saved.end, direction: saved.direction });
          return;
        }
        this._sync(input);
        clearComposition(this._control);
      });
      this._listen(input, 'blur', () => {
        if (input !== this.textarea || this._detaching) return;
        const valid = this._valid(input);
        this.blur();
        if (valid && typeof this.engine.blurFocus === 'function') this.engine.blurFocus();
      });
      return input;
    }

    _keyDown(event, input) {
      if (!this._valid(input)) return;
      event.stopPropagation();
      const el = this._control;
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Tab') {
        event.preventDefault();
        this._sync(input);
        if (typeof this.engine.moveFocus === 'function') this.engine.moveFocus(event.shiftKey ? -1 : 1);
        return;
      }
      if (event.key === 'Enter' && tag(el) !== 'textarea') {
        event.preventDefault();
        this._sync(input);
        if (typeof this.engine.submitForm === 'function') this.engine.submitForm(el);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        if (this._composition) {
          // 更换宿主节点，丢弃取消后延迟到达的 compositionend/input。
          this._cancelComposition(true);
          this.blur();
          this.attach(el);
        } else if (typeof this.engine.blurFocus === 'function') {
          this.engine.blurFocus();
        } else {
          this.blur();
        }
      }
      // 其余键（含 Cmd/Ctrl+A/C/X/V/Z、Shift+方向键）全部由原生 textarea 处理。
    }

    attach(el, caret) {
      if (this._destroyed || !this.engine || !editableControl(el) || this.engine._active === false || this.engine._destroyed || this.engine._dormant) return false;
      if (this._control === el && this._valid(this.textarea)) {
        const input = this.textarea;
        // 同一控件重复定位不能重写 value；否则原生撤销栈与正在进行的组合会丢失。
        if (!this._composition && input.value !== valueOf(el)) input.value = valueOf(el);
        if (caret != null && !this._composition) this._writeSelection(input, selectionFor(el, caret));
        this.position();
        try { input.focus({ preventScroll: true }); } catch (e) { input.focus(); }
        this._sync(input);
        return true;
      }
      this.blur();
      this._control = el;
      this._doc = this.engine.doc;
      this._docGen = this.engine.docGen;
      const input = this._makeInput(el);
      if (!input) { this._control = null; return false; }
      this.element = this.textarea = input;
      this._writeSelection(input, selectionFor(el, caret));
      input.scrollLeft = Number(el._textScrollX) || 0;
      input.scrollTop = Number(el._textScrollY) || 0;
      this.position();
      try { input.focus({ preventScroll: true }); } catch (e) { input.focus(); }
      this._sync(input);
      return true;
    }

    setSelection(anchor, caret) {
      const input = this.textarea;
      if (!this._valid(input) || this._composition) return;
      this._writeSelection(input, { start: Math.min(anchor, caret), end: Math.max(anchor, caret), direction: caret < anchor ? 'backward' : 'forward' });
      this._sync(input);
    }

    position() {
      const input = this.textarea;
      if (!this._valid(input)) {
        if (input) this.blur();
        return null;
      }
      const engine = this.engine;
      const el = this._control;
      const box = el._box;
      const canvas = engine.canvas;
      const canvasRect = canvas && canvas.getBoundingClientRect ? canvas.getBoundingClientRect() : { left: 0, top: 0, width: 0, height: 0 };
      const visual = Aurora.Visual;
      const origin = box && visual && visual.rect ? visual.rect(box, engine) : {
        x: box ? (box.x || 0) - (engine.scrollX || 0) : 0,
        y: box ? (box.y || 0) - (engine.scrollY || 0) : 0
      };
      const sx = engine.viewport && engine.viewport.width && canvasRect.width ? canvasRect.width / engine.viewport.width : 1;
      const sy = engine.viewport && engine.viewport.height && canvasRect.height ? canvasRect.height / engine.viewport.height : 1;
      const style = el._style || box && box.style || {};
      const insetX = box ? (box.contentX || 0) - (box.x || 0) : 0;
      const insetY = box ? (box.contentY || 0) - (box.y || 0) : 0;
      const left = canvasRect.left + (origin.x + insetX) * sx;
      const top = canvasRect.top + (origin.y + insetY) * sy;
      input.style.left = left + 'px';
      input.style.top = top + 'px';
      input.style.width = Math.max(1, box && box.contentW || 1) * sx + 'px';
      input.style.height = Math.max(1, box && box.contentH || style.lineHeight || 20) * sy + 'px';
      input.style.fontFamily = style.fontFamily || 'sans-serif';
      input.style.fontSize = (style.fontSize || 16) * sy + 'px';
      input.style.fontWeight = String(style.fontWeight || 400);
      input.style.fontStyle = style.fontStyle || 'normal';
      input.style.lineHeight = (style.lineHeight || (style.fontSize || 16) * 1.2) * sy + 'px';
      input.style.letterSpacing = (style.letterSpacing || 0) * sx + 'px';
      input.style.webkitTextSecurity = type(el) === 'password' ? 'disc' : 'none';
      input.readOnly = has(el, 'readonly');
      return { x: left, y: top, w: box && box.contentW || 1, h: box && box.contentH || 1 };
    }

    blur() {
      if (this._detaching) return;
      const input = this.textarea;
      if (!input && !this._control) return;
      if (this._composition) this._cancelComposition(false);
      else if (input) this._sync(input);
      this._detaching = true;
      this._listeners.forEach(function (entry) { entry.target.removeEventListener(entry.name, entry.listener); });
      this._listeners = [];
      this.element = this.textarea = null;
      if (input) {
        // 先断开监听，再移除节点/清空密码；原生迟到事件无法落入下一个页面。
        if (typeof input.blur === 'function') input.blur();
        if (input.parentNode) input.parentNode.removeChild(input);
        input.value = '';
      }
      clearComposition(this._control);
      this._control = this._doc = this._docGen = this._composition = null;
      this._detaching = false;
    }

    destroy() {
      this.blur();
      this._destroyed = true;
      this.engine = null;
    }
  }

  Aurora.TextInput = { Adapter: Adapter };
})(typeof window !== 'undefined' ? window : globalThis);
