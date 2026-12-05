/* Aurora 内核 · 表单与控件状态：默认值、禁用语义、焦点顺序与原生提交 */
(function (global) {
  'use strict';

  const Aurora = global.Aurora || (global.Aurora = {});

  const CONTROL_TAGS = { input: 1, textarea: 1, select: 1, button: 1 };
  const LABELABLE_TAGS = { input: 1, textarea: 1, select: 1, button: 1, output: 1, meter: 1, progress: 1 };
  const SUBMIT_TYPES = { submit: 1, image: 1 };
  const BUTTON_TYPES = { submit: 1, reset: 1, button: 1, menu: 1 };
  const TEXT_TYPES = {
    '': 1, text: 1, search: 1, url: 1, tel: 1, email: 1, password: 1, number: 1,
    date: 1, month: 1, week: 1, time: 1, 'datetime-local': 1, color: 1
  };

  function tag(el) { return el && el.nodeType === 1 ? String(el.tagName || el.nodeName || '').toLowerCase() : ''; }
  function attrs(el) { return (el && el.attributes) || {}; }
  function hasAttr(el, name) { return Object.prototype.hasOwnProperty.call(attrs(el), name); }
  function attr(el, name, fallback) {
    const a = attrs(el);
    return hasAttr(el, name) ? a[name] : fallback;
  }
  function children(el) { return el && el.children ? el.children : []; }
  function elementChildren(el) {
    return children(el).filter(function (child) { return child && child.nodeType === 1; });
  }
  function controlsIn(root) {
    const out = [];
    walk(root, function (el) { if (CONTROL_TAGS[tag(el)]) out.push(el); });
    return out;
  }
  function walk(root, fn) {
    if (!root) return;
    if (root.nodeType === 1) fn(root);
    const kids = children(root);
    for (let i = 0; i < kids.length; i++) {
      if (kids[i] && (kids[i].nodeType === 1 || kids[i].nodeType === 9)) walk(kids[i], fn);
    }
  }
  function textContent(el) {
    let text = '';
    function visit(node) {
      if (!node) return;
      if (node.nodeType === 3) { text += node.data || ''; return; }
      const kids = children(node);
      for (let i = 0; i < kids.length; i++) visit(kids[i]);
    }
    visit(el);
    return text;
  }
  function normalizeLineBreaks(value) {
    return String(value == null ? '' : value).replace(/\r\n?/g, '\n');
  }
  function formLineBreaks(value) {
    return normalizeLineBreaks(value).replace(/\n/g, '\r\n');
  }
  function inputType(el) {
    return tag(el) === 'input' ? String(attr(el, 'type', 'text') || 'text').toLowerCase() : tag(el);
  }
  function isFormControl(el) { return !!(el && CONTROL_TAGS[tag(el)]); }

  function optionElements(select) {
    const out = [];
    function visit(node) {
      const kids = children(node);
      for (let i = 0; i < kids.length; i++) {
        const c = kids[i];
        if (!c || c.nodeType !== 1) continue;
        if (tag(c) === 'option') out.push(c);
        else visit(c);
      }
    }
    visit(select);
    return out;
  }
  function optionValue(option) {
    return hasAttr(option, 'value') ? String(attr(option, 'value', '')) : textContent(option);
  }
  function optionDisabled(option) {
    if (hasAttr(option, 'disabled')) return true;
    let p = option && option.parent;
    while (p) {
      if (tag(p) === 'optgroup' && hasAttr(p, 'disabled')) return true;
      if (tag(p) === 'select') break;
      p = p.parent;
    }
    return false;
  }
  function selectedOptions(select) {
    const options = optionElements(select);
    const selected = [];
    for (let i = 0; i < options.length; i++) {
      const option = options[i];
      const value = option._selected != null ? !!option._selected : hasAttr(option, 'selected');
      if (value) selected.push(option);
    }
    if (!selected.length && !hasAttr(select, 'multiple') && options.length) {
      const first = options.find(function (option) { return !optionDisabled(option); }) || options[0];
      if (first) selected.push(first);
    }
    return selected;
  }
  function selectedIndex(select) {
    const options = optionElements(select);
    const selected = selectedOptions(select);
    if (!selected.length) return -1;
    return options.indexOf(selected[0]);
  }

  /* ---------------- 文本值与初始化 ---------------- */

  function textValue(el) {
    if (!el) return '';
    const t = tag(el);
    if (t === 'textarea') return normalizeLineBreaks(el._value != null ? el._value : textContent(el));
    if (t === 'select') {
      const selected = selectedOptions(el);
      return selected.length ? optionValue(selected[0]) : '';
    }
    if (t === 'option') return optionValue(el);
    if (t === 'button') return el._value != null ? String(el._value) : textContent(el);
    if (t === 'input') {
      const type = inputType(el);
      if (type === 'checkbox' || type === 'radio') return String(el._value != null ? el._value : attr(el, 'value', 'on') || 'on');
      return String(el._value != null ? el._value : attr(el, 'value', '') || '');
    }
    return String(el._value != null ? el._value : '');
  }

  function setTextValue(el, value) {
    if (!el) return;
    const v = normalizeLineBreaks(value);
    el._value = v;
    if (tag(el) === 'select') {
      const options = optionElements(el);
      const target = String(value == null ? '' : value);
      let found = false;
      for (let i = 0; i < options.length; i++) {
        const yes = optionValue(options[i]) === target;
        options[i]._selected = yes;
        if (yes) found = true;
      }
      if (!found && options.length && !hasAttr(el, 'multiple')) options[0]._selected = true;
      el._selectedIndex = selectedIndex(el);
    }
  }

  function initializeControl(el, force) {
    const t = tag(el);
    const type = inputType(el);
    if (t === 'input') {
      const initial = String(attr(el, 'value', '') == null ? '' : attr(el, 'value', ''));
      if (force || el._defaultValue == null) el._defaultValue = initial;
      if (force || el._value == null) el._value = initial;
      if (type === 'checkbox' || type === 'radio') {
        const checked = hasAttr(el, 'checked');
        if (force || el._defaultChecked == null) el._defaultChecked = checked;
        if (force || el._checked == null) el._checked = checked;
      }
    } else if (t === 'textarea') {
      const initial = normalizeLineBreaks(textContent(el));
      if (force || el._defaultValue == null) el._defaultValue = initial;
      if (force || el._value == null) el._value = initial;
    } else if (t === 'select') {
      const options = optionElements(el);
      for (let i = 0; i < options.length; i++) {
        if (force || options[i]._defaultSelected == null) options[i]._defaultSelected = hasAttr(options[i], 'selected');
        if (force || options[i]._selected == null) options[i]._selected = options[i]._defaultSelected;
      }
      if (!hasAttr(el, 'multiple')) {
        const picked = selectedOptions(el);
        if (picked.length > 1) {
          let keep = picked[0];
          for (let i = 0; i < picked.length; i++) if (picked[i]._defaultSelected) keep = picked[i];
          for (let i = 0; i < options.length; i++) options[i]._selected = options[i] === keep;
        }
      }
      const current = selectedIndex(el);
      if (force || el._defaultSelectedIndex == null) el._defaultSelectedIndex = current;
      el._selectedIndex = current;
    }
    if (el._selectionStart == null) {
      const len = textValue(el).length;
      el._selectionStart = el._selectionEnd = el._caret == null ? len : el._caret;
    }
    el._formsInitialized = true;
  }

  function initialize(doc, options) {
    const force = !!(options && options.force);
    controlsIn(doc).forEach(function (el) { initializeControl(el, force); });
    return doc;
  }

  /* ---------------- 文档、表单所有者与禁用语义 ---------------- */

  function documentRoot(node) {
    let p = node;
    while (p && p.parent) p = p.parent;
    return p && p.nodeType === 9 ? p : (p && p.ownerDocument) || null;
  }
  function findById(root, id) {
    let found = null;
    walk(root, function (el) {
      if (!found && String(attr(el, 'id', '')) === String(id)) found = el;
    });
    return found;
  }
  function nearestForm(el) {
    let p = el;
    while (p) {
      if (tag(p) === 'form') return p;
      p = p.parent;
    }
    return null;
  }
  function formOwner(el, doc) {
    if (!el || !isFormControl(el)) return null;
    if (hasAttr(el, 'form')) {
      const id = attr(el, 'form', '');
      const owner = id ? findById(doc || documentRoot(el), id) : null;
      return owner && tag(owner) === 'form' ? owner : null;
    }
    return nearestForm(el);
  }
  function nodePath(el) {
    const path = [];
    let current = el;
    while (current && current.parent) {
      const parent = current.parent;
      path.unshift((parent.children || []).indexOf(current));
      current = parent;
    }
    return path;
  }
  function nodeAtPath(root, path) {
    let current = root;
    for (let i = 0; current && i < path.length; i++) current = (current.children || [])[path[i]];
    return current && current.nodeType === 1 ? current : null;
  }
  function controls(doc) { return controlsIn(doc); }
  function firstLegend(fieldset) {
    const kids = elementChildren(fieldset);
    for (let i = 0; i < kids.length; i++) if (tag(kids[i]) === 'legend') return kids[i];
    return null;
  }
  function isDescendantOf(el, ancestor) {
    let p = el;
    while (p) {
      if (p === ancestor) return true;
      p = p.parent;
    }
    return false;
  }
  function isDisabled(el) {
    if (!el) return false;
    if (hasAttr(el, 'disabled')) return true;
    let p = el.parent;
    while (p) {
      if (tag(p) === 'fieldset' && hasAttr(p, 'disabled')) {
        const legend = firstLegend(p);
        if (!legend || !isDescendantOf(el, legend)) return true;
      }
      p = p.parent;
    }
    return false;
  }
  function isHidden(el) {
    if (!el) return true;
    if (hasAttr(el, 'hidden')) return true;
    if (inputType(el) === 'hidden') return true;
    const style = el._style || {};
    return style.display === 'none' || style.visibility === 'hidden' || String(attr(el, 'aria-hidden', '')).toLowerCase() === 'true';
  }
  function formControls(form, doc) {
    const root = doc || documentRoot(form) || form;
    return controlsIn(root).filter(function (control) { return formOwner(control, root) === form; });
  }

  /* ---------------- radio、标签与焦点 ---------------- */

  function radioGroup(control, doc) {
    if (!control || tag(control) !== 'input' || inputType(control) !== 'radio') return [];
    const name = String(attr(control, 'name', '') || '');
    if (!name) return [control];
    const owner = formOwner(control, doc || documentRoot(control));
    const root = doc || documentRoot(control) || control;
    return controlsIn(root).filter(function (candidate) {
      return tag(candidate) === 'input' && inputType(candidate) === 'radio' &&
        String(attr(candidate, 'name', '') || '') === name && formOwner(candidate, root) === owner;
    });
  }
  function labelControl(label, doc) {
    if (!label || tag(label) !== 'label') return null;
    const root = doc || documentRoot(label) || label;
    if (hasAttr(label, 'for')) {
      const target = findById(root, attr(label, 'for', ''));
      return target && LABELABLE_TAGS[tag(target)] ? target : null;
    }
    let found = null;
    walk(label, function (el) {
      if (!found && el !== label && LABELABLE_TAGS[tag(el)] && !(tag(el) === 'input' && inputType(el) === 'hidden')) found = el;
    });
    return found;
  }
  function labelsFor(control, doc) {
    const root = doc || documentRoot(control) || control;
    const out = [];
    walk(root, function (el) {
      if (tag(el) !== 'label') return;
      if (labelControl(el, root) === control) out.push(el);
    });
    return out;
  }
  function activate(control, options) {
    if (!control || isDisabled(control)) return false;
    initializeControl(control, false);
    const type = inputType(control);
    // 兼容 activate(control, doc) 与 activate(control, { doc }) 两种宿主调用方式。
    const root = options && options.nodeType === 9 ? options : (options && options.doc) || documentRoot(control);
    if (tag(control) === 'input' && type === 'radio') {
      const group = radioGroup(control, root);
      let changed = false;
      group.forEach(function (radio) {
        const next = radio === control;
        if (!!radio._checked !== next) changed = true;
        radio._checked = next;
      });
      return changed;
    }
    if (tag(control) === 'input' && type === 'checkbox') {
      const old = !!control._checked;
      control._checked = !old;
      return old !== control._checked;
    }
    return false;
  }

  function tabIndex(el) {
    if (hasAttr(el, 'tabindex')) {
      const n = parseInt(attr(el, 'tabindex', ''), 10);
      return isFinite(n) ? n : 0;
    }
    return 0;
  }
  function naturallyFocusable(el) {
    const t = tag(el);
    if (isHidden(el) || isDisabled(el) || tabIndex(el) < 0) return false;
    if (CONTROL_TAGS[t]) return !(t === 'input' && inputType(el) === 'hidden');
    if ((t === 'a' || t === 'area') && hasAttr(el, 'href')) return true;
    return hasAttr(el, 'contenteditable') || hasAttr(el, 'tabindex');
  }
  function focusableOrder(root, options) {
    const list = [];
    walk(root, function (el) { if (naturallyFocusable(el)) list.push(el); });
    const include = options && options.include;
    const filtered = include ? list.filter(include) : list;
    return filtered.map(function (el, index) { return { el: el, index: index, tab: tabIndex(el) }; })
      .sort(function (a, b) {
        const ap = a.tab > 0 ? 0 : 1;
        const bp = b.tab > 0 ? 0 : 1;
        return ap - bp || (ap ? a.index - b.index : a.tab - b.tab || a.index - b.index);
      }).map(function (item) { return item.el; });
  }

  /* ---------------- successful controls 与 URL 编码 ---------------- */

  function successfulControls(form, submitter, doc) {
    const root = doc || documentRoot(form) || form;
    const chosenSubmitter = submitter && submitter.el ? submitter.el : submitter;
    const controls = formControls(form, root);
    const entries = [];
    for (let i = 0; i < controls.length; i++) {
      const el = controls[i];
      const t = tag(el);
      const type = inputType(el);
      const name = String(attr(el, 'name', '') || '');
      if (!name || isDisabled(el)) continue;
      if (t === 'input') {
        if (type === 'reset' || type === 'button' || type === 'file') continue;
        if (SUBMIT_TYPES[type]) {
          if (el !== chosenSubmitter) continue;
          entries.push({ name: name, value: type === 'image' ? '' : String(attr(el, 'value', 'Submit') || 'Submit'), control: el });
          continue;
        }
        if ((type === 'checkbox' || type === 'radio') && !el._checked) continue;
        entries.push({ name: name, value: formLineBreaks(textValue(el)), control: el });
      } else if (t === 'textarea') {
        entries.push({ name: name, value: formLineBreaks(textValue(el)), control: el });
      } else if (t === 'select') {
        const selected = selectedOptions(el);
        for (let j = 0; j < selected.length; j++) {
          if (optionDisabled(selected[j])) continue;
          entries.push({ name: name, value: formLineBreaks(optionValue(selected[j])), control: el, option: selected[j] });
        }
      } else if (t === 'button') {
        const buttonType = String(attr(el, 'type', 'submit') || 'submit').toLowerCase();
        if (buttonType === 'submit' && el === chosenSubmitter) {
          entries.push({ name: name, value: String(attr(el, 'value', '') || ''), control: el });
        }
      }
    }
    return entries;
  }

  function encodedComponent(value) {
    return encodeURIComponent(String(value == null ? '' : value))
      .replace(/%20/g, '+').replace(/!/g, '%21').replace(/'/g, '%27')
      .replace(/\(/g, '%28').replace(/\)/g, '%29').replace(/~/g, '%7E');
  }
  function urlEncode(entries) {
    return (entries || []).map(function (entry) {
      return encodedComponent(entry.name) + '=' + encodedComponent(entry.value);
    }).join('&');
  }
  function overrideAttr(form, submitter, name, fallback) {
    const a = submitter && hasAttr(submitter, name) ? attr(submitter, name, fallback) : attr(form, name, fallback);
    return a == null ? fallback : a;
  }
  function resolveURL(action, baseURL) {
    const raw = String(action || '');
    if (typeof URL === 'function') {
      try { return new URL(raw || (baseURL || ''), baseURL || undefined).href; } catch (e) { /* 使用轻量回退 */ }
    }
    return raw || String(baseURL || '');
  }
  function appendQuery(url, query) {
    if (!query) return url;
    const hashAt = url.indexOf('#');
    const hash = hashAt >= 0 ? url.slice(hashAt) : '';
    const base = hashAt >= 0 ? url.slice(0, hashAt) : url;
    return base + (base.indexOf('?') >= 0 ? (/[?&]$/.test(base) ? '' : '&') : '?') + query + hash;
  }

  function validation(form, options) {
    const opts = options || {};
    const submitter = opts.submitter && opts.submitter.el ? opts.submitter.el : opts.submitter;
    const noValidate = hasAttr(form, 'novalidate') || (submitter && hasAttr(submitter, 'formnovalidate'));
    const invalid = [];
    if (!noValidate) {
      const controls = formControls(form, opts.doc);
      for (let i = 0; i < controls.length; i++) {
        const el = controls[i];
        if (!hasAttr(el, 'required') || isDisabled(el)) continue;
        const type = inputType(el);
        let bad = false;
        if (type === 'radio') {
          bad = !radioGroup(el, opts.doc).some(function (radio) { return !isDisabled(radio) && !!radio._checked; });
        } else if (type === 'checkbox') {
          bad = !el._checked;
        } else if (tag(el) === 'select') {
          bad = !selectedOptions(el).some(function (option) { return !optionDisabled(option) && optionValue(option) !== ''; });
        } else {
          bad = textValue(el) === '';
        }
        if (bad && invalid.indexOf(el) === -1) {
          el._validationMessage = '请填写此字段';
          invalid.push(el);
        } else if (!bad) {
          el._validationMessage = '';
        }
      }
    }
    return { valid: invalid.length === 0, invalid: invalid, firstInvalid: invalid[0] || null, noValidate: noValidate };
  }

  function reset(form, doc) {
    initialize(doc || form, { force: false });
    const controls = formControls(form, doc);
    for (let i = 0; i < controls.length; i++) {
      const el = controls[i];
      const t = tag(el);
      const type = inputType(el);
      if (t === 'input' || t === 'textarea') {
        el._value = el._defaultValue == null ? '' : el._defaultValue;
        if (type === 'checkbox' || type === 'radio') el._checked = !!el._defaultChecked;
        el._selectionStart = el._selectionEnd = el._caret = textValue(el).length;
      } else if (t === 'select') {
        const options = optionElements(el);
        for (let j = 0; j < options.length; j++) options[j]._selected = !!options[j]._defaultSelected;
        if (!hasAttr(el, 'multiple') && !options.some(function (option) { return option._selected; }) && options.length) options[0]._selected = true;
        el._selectedIndex = selectedIndex(el);
      }
      el._validationMessage = '';
    }
    return form;
  }

  function snapshot(doc) {
    const controls = controlsIn(doc).map(function (el) {
      const record = {
        path: nodePath(el),
        tag: tag(el),
        id: attr(el, 'id', ''),
        name: attr(el, 'name', ''),
        value: textValue(el),
        caret: el._caret,
        selectionStart: el._selectionStart,
        selectionEnd: el._selectionEnd,
        checked: el._checked,
        selectedIndex: el._selectedIndex,
        validationMessage: el._validationMessage || ''
      };
      if (tag(el) === 'select') record.selected = optionElements(el).map(function (option) { return !!option._selected; });
      return record;
    });
    return { version: 1, controls: controls };
  }

  function restore(doc, state) {
    if (!state) return doc;
    const records = state.controls || state;
    const controls = controlsIn(doc);
    for (let i = 0; i < records.length; i++) {
      const record = records[i] || {};
      let el = record.element;
      if (!el || controls.indexOf(el) < 0) {
        if (record.path) {
          const byPath = nodeAtPath(doc, record.path);
          if (byPath && CONTROL_TAGS[tag(byPath)]) el = byPath;
        }
      }
      if (!el || controls.indexOf(el) < 0) {
        el = controls.find(function (candidate) {
          return tag(candidate) === record.tag && String(attr(candidate, 'id', '')) === String(record.id || '') &&
            String(attr(candidate, 'name', '')) === String(record.name || '');
        });
      }
      if (!el) continue;
      initializeControl(el, false);
      if (tag(el) === 'select') {
        const options = optionElements(el);
        if (record.selected) for (let j = 0; j < options.length; j++) options[j]._selected = !!record.selected[j];
        el._selectedIndex = selectedIndex(el);
      } else {
        el._value = record.value == null ? '' : String(record.value);
        if (record.checked != null) el._checked = !!record.checked;
        if (record.caret != null) el._caret = record.caret;
        if (record.selectionStart != null) el._selectionStart = record.selectionStart;
        if (record.selectionEnd != null) el._selectionEnd = record.selectionEnd;
      }
      el._validationMessage = record.validationMessage || '';
    }
    return doc;
  }

  function serialize(form, submitterOrOptions, maybeOptions) {
    const parsed = normalizeSubmissionArgs(submitterOrOptions, maybeOptions);
    return urlEncode(successfulControls(form, parsed.submitter, parsed.options && parsed.options.doc));
  }
  function normalizeSubmissionArgs(arg, options) {
    if (arg && (arg.nodeType === 1 || arg.el)) return { submitter: arg.nodeType === 1 ? arg : arg.el, options: options || {} };
    const opts = arg || {};
    return { submitter: opts.submitter && opts.submitter.el ? opts.submitter.el : opts.submitter, options: opts };
  }
  function serializeForm(form, submitterOrOptions, maybeOptions) {
    const parsed = normalizeSubmissionArgs(submitterOrOptions, maybeOptions);
    const opts = parsed.options || {};
    initialize(opts.doc || form, { force: false });
    const submitter = parsed.submitter;
    const check = validation(form, { submitter: submitter, doc: opts.doc });
    const method = String(overrideAttr(form, submitter, 'formmethod', attr(form, 'method', 'get') || 'get')).toUpperCase();
    const enctype = String(overrideAttr(form, submitter, 'formenctype', attr(form, 'enctype', 'application/x-www-form-urlencoded') || 'application/x-www-form-urlencoded')).toLowerCase();
    const action = resolveURL(overrideAttr(form, submitter, 'formaction', attr(form, 'action', '') || ''), opts.baseURL || (opts.url || ''));
    const target = String(overrideAttr(form, submitter, 'formtarget', attr(form, 'target', '') || ''));
    const entries = successfulControls(form, submitter, opts.doc);
    const query = urlEncode(entries);
    const get = method === 'GET' || method === 'DIALOG';
    return {
      valid: check.valid,
      validation: check,
      entries: entries,
      method: method === 'DIALOG' ? 'GET' : method,
      enctype: enctype,
      target: target,
      action: get ? appendQuery(action, query) : action,
      url: get ? appendQuery(action, query) : action,
      query: query,
      body: get ? null : query,
      headers: get ? {} : { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
      submitter: submitter || null
    };
  }
  function buildSubmission(form, submitter, doc, baseURL) {
    // 引擎使用固定的四参数入口；baseURL 只影响相对 action 的解析。
    const result = serializeForm(form, {
      submitter: submitter && submitter.el ? submitter.el : submitter,
      doc: doc || documentRoot(form),
      baseURL: baseURL || ''
    });
    result.invalid = result.valid ? null : result.validation.invalid.slice();
    return result;
  }

  function submit(form, submitterOrOptions, maybeOptions) {
    const result = serializeForm(form, submitterOrOptions, maybeOptions);
    if (!result.valid) {
      const opts = (maybeOptions || (submitterOrOptions && !submitterOrOptions.nodeType ? submitterOrOptions : {})) || {};
      const first = result.validation.firstInvalid;
      if (first && opts.engine && typeof opts.engine.focusControl === 'function') opts.engine.focusControl(first);
      return result;
    }
    const opts = (maybeOptions || (submitterOrOptions && !submitterOrOptions.nodeType ? submitterOrOptions : {})) || {};
    if (opts.engine && typeof opts.engine.navigateForm === 'function') opts.engine.navigateForm(result);
    return result;
  }

  const Forms = {
    textValue: textValue,
    setTextValue: setTextValue,
    initialize: initialize,
    initializeControl: initializeControl,
    snapshot: snapshot,
    snapshotDocument: snapshot,
    restore: restore,
    restoreDocument: restore,
    disabled: isDisabled,
    isDisabled: isDisabled,
    hidden: isHidden,
    controls: controls,
    formOwner: formOwner,
    owner: formOwner,
    formControls: formControls,
    radioGroup: radioGroup,
    labelsFor: labelsFor,
    labelControl: labelControl,
    activate: activate,
    optionElements: optionElements,
    selectedOptions: selectedOptions,
    focusableOrder: focusableOrder,
    focusables: focusableOrder,
    successfulControls: successfulControls,
    serializeEntries: successfulControls,
    encode: urlEncode,
    urlEncode: urlEncode,
    serialize: serialize,
    serializeForm: serializeForm,
    buildSubmission: buildSubmission,
    buildRequest: serializeForm,
    request: serializeForm,
    validate: validation,
    checkValidity: function (form, options) { return validation(form, options).valid; },
    reset: reset,
    resetForm: reset,
    submit: submit,
    submitForm: submit
  };

  Aurora.Forms = Forms;
})(typeof window !== 'undefined' ? window : globalThis);
