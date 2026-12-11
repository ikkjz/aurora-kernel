/* Aurora 内核 · HTML 解析器：词法分析 + 树构建 */
(function (global) {
  'use strict';

  const Entities = global.Aurora.Entities;

  const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
    'link', 'meta', 'param', 'source', 'track', 'wbr', 'keygen']);

  const RAWTEXT = new Set(['script', 'style', 'xmp', 'iframe', 'noembed', 'noframes']);
  const RCDATA = new Set(['textarea', 'title']);

  const HEAD_TAGS = new Set(['base', 'link', 'meta', 'title', 'style', 'script', 'noscript', 'template']);

  const CLOSES_P = new Set(['address', 'article', 'aside', 'blockquote', 'details', 'div', 'dl',
    'fieldset', 'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
    'header', 'hgroup', 'hr', 'main', 'menu', 'nav', 'ol', 'p', 'pre', 'section', 'table', 'ul']);

  const LIST_STOP = new Set(['ul', 'ol', 'dl', 'menu', 'table', 'body']);

  function createElement(tagName, attrs) {
    const el = {
      nodeType: 1,
      nodeName: tagName.toUpperCase(),
      tagName: tagName,
      attributes: attrs || {},
      children: [],
      parent: null,
      classes: [],
      id: ''
    };
    const cls = el.attributes['class'];
    if (cls) el.classes = cls.split(/\s+/).filter(Boolean);
    if (el.attributes.id) el.id = el.attributes.id;
    return el;
  }

  function createText(data) {
    return { nodeType: 3, nodeName: '#text', data: data, parent: null };
  }

  function appendChild(parent, child) {
    child.parent = parent;
    parent.children.push(child);
  }

  class Parser {
    constructor(html) {
      this.html = String(html == null ? '' : html);
      this.i = 0;
      this.len = this.html.length;

      this.doc = { nodeType: 9, nodeName: '#document', children: [], documentElement: null, head: null, body: null };
      this.htmlEl = createElement('html', {});
      this.headEl = createElement('head', {});
      this.bodyEl = createElement('body', {});
      appendChild(this.doc, this.htmlEl);
      appendChild(this.htmlEl, this.headEl);
      appendChild(this.htmlEl, this.bodyEl);

      this.stack = [this.htmlEl];
      this.phase = 'head'; // head | body
    }

    /* ---------- helpers ---------- */

    switchToBody() {
      this.phase = 'body';
      this.stack = [this.htmlEl, this.bodyEl];
    }

    currentParent() {
      if (this.phase === 'head') {
        // 头部内容只允许出现在 head 下
        return this.headEl;
      }
      const top = this.stack[this.stack.length - 1];
      return top || this.bodyEl;
    }

    appendText(raw) {
      if (!raw) return;
      const isWhitespace = /^[\t\n\f\r ]*$/.test(raw);
      if (this.phase === 'head') {
        if (isWhitespace) return;
        // 头部阶段的普通文本会促使进入 body
        this.switchToBody();
      }
      if (!this.stack.length) this.switchToBody();
      const parent = this.stack[this.stack.length - 1] || this.bodyEl;
      if (!parent || parent.nodeType !== 1) return;
      const data = Entities.decode(raw);
      const last = parent.children[parent.children.length - 1];
      if (last && last.nodeType === 3) {
        last.data += data;
      } else {
        appendChild(parent, createText(data));
      }
    }

    autoClose(names, stops) {
      for (let i = this.stack.length - 1; i > 0; i--) {
        const t = this.stack[i].tagName;
        if (names.has(t)) {
          this.stack.length = i;
          return true;
        }
        if (stops && stops.has(t)) return false;
      }
      return false;
    }

    closeInScope(tag) {
      for (let i = this.stack.length - 1; i > 0; i--) {
        if (this.stack[i].tagName === tag) {
          this.stack.length = i;
          return true;
        }
      }
      return false;
    }

    readUntil(str, from) {
      const idx = this.lowerCache().indexOf(str, from);
      return idx === -1 ? this.len : idx;
    }

    /** 全文小写缓存：rawtext 扫描需要多次查找，避免每个 <style>/<script> 都重建一遍 */
    lowerCache() {
      if (this._lower == null) this._lower = this.html.toLowerCase();
      return this._lower;
    }

    /* ---------- tag scanning ---------- */

    parseAttributes(from) {
      const html = this.html;
      const attrs = {};
      let i = from;
      let selfClosing = false;
      while (i < this.len) {
        // 跳过空白
        while (i < this.len && /[\s/]/.test(html[i])) {
          if (html[i] === '/' && html[i + 1] === '>') { selfClosing = true; break; }
          i++;
        }
        if (i >= this.len) break;
        if (html[i] === '>') { i++; break; }
        if (html[i] === '/' && html[i + 1] === '>') { selfClosing = true; i += 2; break; }

        // 属性名
        let name = '';
        while (i < this.len && !/[\s=/>]/.test(html[i])) {
          name += html[i++];
        }
        if (!name) { i++; continue; }
        name = name.toLowerCase();

        while (i < this.len && /\s/.test(html[i])) i++;
        let value = '';
        if (html[i] === '=') {
          i++;
          while (i < this.len && /\s/.test(html[i])) i++;
          if (html[i] === '"' || html[i] === "'") {
            const quote = html[i++];
            const start = i;
            while (i < this.len && html[i] !== quote) i++;
            value = html.slice(start, i);
            if (html[i] === quote) i++;
          } else {
            const start = i;
            while (i < this.len && !/[\s>]/.test(html[i])) i++;
            value = html.slice(start, i);
          }
          value = Entities.decode(value);
        }
        if (!(name in attrs)) attrs[name] = value;
      }
      return { attrs: attrs, selfClosing: selfClosing, end: i };
    }

    readTagName(start) {
      let name = '';
      let i = start;
      while (i < this.len && /[^\s/>]/.test(this.html[i])) name += this.html[i++];
      return { name: name.toLowerCase(), end: i };
    }

    handleStartTag(tag, attrs, selfClosing) {
      if (tag === 'html') {
        Object.assign(this.htmlEl.attributes, attrs);
        if (attrs.class != null) this.htmlEl.classes = String(attrs.class).split(/\s+/).filter(Boolean);
        if (attrs.id != null) this.htmlEl.id = attrs.id;
        return;
      }
      if (tag === 'head') {
        if (this.phase === 'body') return;
        Object.assign(this.headEl.attributes, attrs);
        this.stack = [this.htmlEl, this.headEl];
        return;
      }
      if (tag === 'body') {
        this.phase = 'body';
        Object.assign(this.bodyEl.attributes, attrs);
        if (attrs.class != null) this.bodyEl.classes = String(attrs.class).split(/\s+/).filter(Boolean);
        if (attrs.id != null) this.bodyEl.id = attrs.id;
        this.stack = [this.htmlEl, this.bodyEl];
        return;
      }

      // 头部标签
      const inHeadContext = this.phase === 'head' && this.stack.length <= 2;
      if (HEAD_TAGS.has(tag) && inHeadContext) {
        const el = createElement(tag, attrs);
        if (RAWTEXT.has(tag) || RCDATA.has(tag)) {
          this.consumeRawText(el, tag);
          appendChild(this.headEl, el);
          return;
        }
        appendChild(this.headEl, el);
        if (!VOID.has(tag) && !selfClosing) this.stack = [this.htmlEl, this.headEl, el];
        return;
      }

      if (this.phase !== 'body') this.switchToBody();

      // 自动闭合规则
      if (CLOSES_P.has(tag)) this.closeInScope('p');
      if (tag === 'li') this.autoClose(new Set(['li']), LIST_STOP);
      if (tag === 'dt' || tag === 'dd') this.autoClose(new Set(['dt', 'dd']), LIST_STOP);
      if (tag === 'option') this.autoClose(new Set(['option']), new Set(['select', 'datalist', 'optgroup']));
      if (tag === 'optgroup') this.autoClose(new Set(['option', 'optgroup']), new Set(['select']));
      if (tag === 'tr') this.autoClose(new Set(['tr', 'td', 'th']), new Set(['table', 'thead', 'tbody', 'tfoot']));
      if (tag === 'td' || tag === 'th') this.autoClose(new Set(['td', 'th']), new Set(['tr', 'table']));
      if (tag === 'thead' || tag === 'tbody' || tag === 'tfoot') {
        this.autoClose(new Set(['thead', 'tbody', 'tfoot']), new Set(['table']));
      }
      if (tag === 'a') this.closeInScope('a');
      if (tag === 'button') this.closeInScope('button');

      // 隐式 tbody / tr
      let parent = this.stack[this.stack.length - 1] || this.bodyEl;
      if (tag === 'tr' && parent.tagName === 'table') {
        const tbody = createElement('tbody', {});
        appendChild(parent, tbody);
        this.stack.push(tbody);
        parent = tbody;
      }
      if ((tag === 'td' || tag === 'th') && parent.tagName === 'tr' && parent.parent &&
          (parent.parent.tagName === 'table')) {
        // 已处于 tr 中，正常插入
      }

      const el = createElement(tag, attrs);
      appendChild(parent, el);

      if (VOID.has(tag) || selfClosing) return;

      if (RAWTEXT.has(tag) || RCDATA.has(tag)) {
        this.consumeRawText(el, tag);
        return;
      }

      this.stack.push(el);
    }

    consumeRawText(el, tag) {
      const html = this.html;
      const lower = this.lowerCache();
      let close = lower.indexOf('</' + tag, this.i);
      if (close === -1) close = this.len;
      let content = html.slice(this.i, close);
      if (RCDATA.has(tag)) content = Entities.decode(content);
      if (content) appendChild(el, createText(content));
      if (close === this.len) {
        this.i = this.len;
        return;
      }
      // 跳过结束标签
      const gt = html.indexOf('>', close);
      this.i = gt === -1 ? this.len : gt + 1;
    }

    handleEndTag(tag) {
      if (tag === 'head') {
        this.stack = [this.htmlEl];
        return;
      }
      if (tag === 'body' || tag === 'html') {
        this.stack = [this.htmlEl];
        return;
      }
      for (let i = this.stack.length - 1; i > 0; i--) {
        if (this.stack[i].tagName === tag) {
          this.stack.length = i;
          return;
        }
      }
      // 未找到对应开始标签：忽略
    }

    /* ---------- main loop ---------- */

    parse() {
      const html = this.html;
      while (this.i < this.len) {
        const lt = html.indexOf('<', this.i);
        if (lt === -1) {
          this.appendText(html.slice(this.i));
          break;
        }
        if (lt > this.i) this.appendText(html.slice(this.i, lt));
        this.i = lt;

        if (html.startsWith('<!--', this.i)) {
          const end = html.indexOf('-->', this.i + 4);
          const data = html.slice(this.i + 4, end === -1 ? this.len : end);
          const parent = this.currentParent();
          if (parent && parent.nodeType === 1) appendChild(parent, { nodeType: 8, data: data, parent: null });
          this.i = end === -1 ? this.len : end + 3;
          continue;
        }

        if (html.startsWith('<!', this.i)) {
          const end = html.indexOf('>', this.i);
          this.i = end === -1 ? this.len : end + 1;
          continue;
        }

        if (html.startsWith('</', this.i)) {
          if (!/[a-zA-Z]/.test(html[this.i + 2] || '')) {
            this.appendText('<');
            this.i++;
            continue;
          }
          const nameInfo = this.readTagName(this.i + 2);
          const end = html.indexOf('>', nameInfo.end);
          this.handleEndTag(nameInfo.name);
          this.i = end === -1 ? this.len : end + 1;
          continue;
        }

        if (/[a-zA-Z]/.test(html[this.i + 1] || '')) {
          const nameInfo = this.readTagName(this.i + 1);
          const attrInfo = this.parseAttributes(nameInfo.end);
          this.i = attrInfo.end;
          this.handleStartTag(nameInfo.name, attrInfo.attrs, attrInfo.selfClosing);
          continue;
        }

        // 普通 '<'
        this.appendText('<');
        this.i++;
      }

      this.doc.documentElement = this.htmlEl;
      this.doc.head = this.headEl;
      this.doc.body = this.bodyEl;
      expandDeclarativeShadowDOM(this.doc);
      return this.doc;
    }
  }

  /* 展开声明式 Shadow DOM（<template shadowrootmode>）：合并进渲染树，并用 <slot> 接管浅层子节点 */
  function expandDeclarativeShadowDOM(doc) {
    function expandInto(host, template) {
      const light = host.children.filter(function (n) { return n !== template; });

      function pickAssigned(node) {
        const slotName = node.attributes.name || '';
        const assigned = light.filter(function (n) {
          if (n.nodeType === 3) return slotName === '';
          if (n.nodeType !== 1) return false;
          return (n.attributes.slot || '') === slotName;
        });
        return assigned.length ? assigned.slice() : (node.children || []).slice();
      }

      // 递归替换 shadow 树中的 <slot>，包括嵌套在普通元素里的插槽
      function fillSlots(container, parentNode) {
        const out = [];
        const kids = (container.children || []).slice();
        for (let i = 0; i < kids.length; i++) {
          const node = kids[i];
          if (node.nodeType === 1 && node.tagName === 'slot') {
            const chosen = pickAssigned(node);
            for (let k = 0; k < chosen.length; k++) {
              chosen[k].parent = parentNode;
              out.push(chosen[k]);
            }
            continue;
          }
          if (node.nodeType === 1) fillSlots(node, node);
          out.push(node);
        }
        container.children = out;
      }

      const shadowRoot = { nodeType: 1, children: (template.children || []).slice() };
      fillSlots(shadowRoot, host);
      for (let i = 0; i < shadowRoot.children.length; i++) {
        shadowRoot.children[i].parent = host;
      }
      host.children = shadowRoot.children;
      host.shadowRoot = { children: shadowRoot.children };
    }

    function walk(el) {
      let changed = true;
      while (changed) {
        changed = false;
        for (let i = 0; i < el.children.length; i++) {
          const c = el.children[i];
          if (c.nodeType !== 1) continue;
          if (c.tagName === 'template' &&
              (c.attributes.shadowrootmode != null || ('shadowroot' in c.attributes))) {
            expandInto(el, c);
            changed = true;
            break;
          }
        }
      }
      for (let i = 0; i < el.children.length; i++) {
        const c = el.children[i];
        if (c.nodeType === 1) walk(c);
      }
    }

    if (doc && doc.documentElement) walk(doc.documentElement);
  }

  function parse(html) {
    return new Parser(html).parse();
  }

  /* 序列化子树，便于 DevTools / 调试 */
  function serialize(node) {
    if (!node) return '';
    if (node.nodeType === 3) return node.data;
    if (node.nodeType === 8) return '<!--' + node.data + '-->';
    if (node.nodeType === 9) return node.children.map(serialize).join('');
    if (node.nodeType === 1) {
      let attrs = '';
      for (const k in node.attributes) {
        attrs += ' ' + k + (node.attributes[k] === '' ? '' : '="' + node.attributes[k] + '"');
      }
      if (VOID.has(node.tagName)) return '<' + node.tagName + attrs + '>';
      return '<' + node.tagName + attrs + '>' + node.children.map(serialize).join('') + '</' + node.tagName + '>';
    }
    return '';
  }

  global.Aurora.HTML = {
    parse: parse,
    serialize: serialize,
    VOID: VOID,
    createElement: createElement,
    createText: createText
  };
})(window);
