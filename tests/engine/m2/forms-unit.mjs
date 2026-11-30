#!/usr/bin/env node
/* Aurora M2 表单单元测试：自包含轻量 HTML 树，不依赖浏览器 DOM。 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');
const source = fs.readFileSync(path.join(root, 'js/forms.js'), 'utf8');
const context = { console, URL, encodeURIComponent, isFinite };
context.window = context;
context.globalThis = context;
vm.runInNewContext(source, context, { filename: 'js/forms.js' });
const Forms = context.Aurora.Forms;
assert.ok(Forms, 'Aurora.Forms 应导出');

function node(tagName, attributes = {}, children = []) {
  const el = { nodeType: 1, nodeName: tagName.toUpperCase(), tagName: tagName.toLowerCase(), attributes: { ...attributes }, children: [], parent: null };
  for (const child of children) append(el, child);
  return el;
}
function text(data) { return { nodeType: 3, nodeName: '#text', data, parent: null }; }
function append(parent, child) { child.parent = parent; parent.children.push(child); return child; }
function documentOf(...roots) {
  const doc = { nodeType: 9, nodeName: '#document', children: [], documentElement: null, body: null };
  const html = node('html');
  const body = node('body');
  append(html, body);
  append(doc, html);
  doc.documentElement = html;
  doc.body = body;
  roots.forEach((root) => append(body, root));
  return doc;
}
function parseAttributes(raw) {
  const attributes = {};
  const re = /([:\w-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  let match;
  while ((match = re.exec(raw))) attributes[match[1].toLowerCase()] = match[2] ?? match[3] ?? match[4] ?? '';
  return attributes;
}
function parseHTML(html) {
  const doc = { nodeType: 9, nodeName: '#document', children: [], documentElement: null, body: null };
  const stack = [doc];
  const voidTags = new Set(['input', 'br', 'hr', 'img', 'meta', 'link']);
  const token = /<!--[\s\S]*?-->|<[^>]*>|[^<]+/g;
  let match;
  while ((match = token.exec(html))) {
    const raw = match[0];
    if (raw.startsWith('<!--')) continue;
    if (raw[0] !== '<') { append(stack.at(-1), text(raw)); continue; }
    if (/^<\//.test(raw)) { if (stack.length > 1) stack.pop(); continue; }
    const start = raw.match(/^<\s*([\w:-]+)([\s\S]*?)\/?\s*>$/);
    if (!start) continue;
    const el = node(start[1], parseAttributes(start[2]));
    append(stack.at(-1), el);
    if (!doc.documentElement && el.tagName === 'html') doc.documentElement = el;
    if (el.tagName === 'body') doc.body = el;
    if (!voidTags.has(el.tagName) && !/\/\s*>$/.test(raw)) stack.push(el);
  }
  if (!doc.documentElement) {
    const oldChildren = doc.children.slice();
    doc.documentElement = node('html');
    doc.body = node('body');
    append(doc.documentElement, doc.body);
    oldChildren.forEach((child) => append(doc.body, child));
    doc.children = [doc.documentElement];
  }
  if (!doc.body) {
    doc.body = node('body');
    append(doc.documentElement, doc.body);
  }
  return doc;
}
function byId(doc, id) {
  let found;
  Forms.controls(doc).forEach((el) => { if (el.attributes.id === id) found = el; });
  return found;
}
function formById(doc, id) {
  let found;
  function visit(n) {
    if (!n || found) return;
    if (n.nodeType === 1 && n.tagName === 'form' && n.attributes.id === id) found = n;
    (n.children || []).forEach(visit);
  }
  visit(doc);
  return found;
}

// 文本域初值、CRLF 表单值、current/default 分离与 reset。
{
  const doc = parseHTML('<form id="f"><input name="q" value="初始"><textarea name="memo">一\n二</textarea><input type="checkbox" name="ok" checked><button name="go" value="yes">提交</button></form>');
  Forms.initialize(doc);
  const controls = Forms.controls(doc);
  const input = controls.find((el) => el.tagName === 'input' && el.attributes.name === 'q');
  const area = controls.find((el) => el.tagName === 'textarea');
  const check = controls.find((el) => el.attributes.name === 'ok');
  assert.equal(Forms.textValue(input), '初始');
  assert.equal(Forms.textValue(area), '一\n二');
  input._value = '改后';
  area._value = '新\n行';
  check._checked = false;
  Forms.reset(formById(doc, 'f'), doc);
  assert.equal(Forms.textValue(input), '初始');
  assert.equal(Forms.textValue(area), '一\n二');
  assert.equal(check._checked, true);
}

// disabled 控件、fieldset legend 例外，以及外置 form 所有者。
{
  const doc = parseHTML('<form id="f"><fieldset disabled><legend><input id="legend-ok" name="legend"></legend><input id="blocked" name="blocked"></fieldset><input id="inside" name="inside"></form><input id="outside" form="f" name="outside">');
  Forms.initialize(doc);
  assert.equal(Forms.disabled(byId(doc, 'blocked')), true);
  assert.equal(Forms.disabled(byId(doc, 'legend-ok')), false);
  assert.equal(Forms.formOwner(byId(doc, 'outside'), doc), formById(doc, 'f'));
  assert.equal(JSON.stringify(Array.from(Forms.formControls(formById(doc, 'f'), doc), (el) => el.attributes.id)), JSON.stringify(['legend-ok', 'blocked', 'inside', 'outside']));
}

// radio 组按 name + form owner 隔离；label 支持 for 与隐式嵌套。
{
  const doc = parseHTML('<form id="a"><label for="r1">甲</label><input id="r1" type="radio" name="x" checked><input id="r2" type="radio" name="x"></form><form id="b"><input id="r3" type="radio" name="x" checked><label><input id="r4" type="checkbox">乙</label></form>');
  Forms.initialize(doc);
  const r1 = byId(doc, 'r1');
  const r2 = byId(doc, 'r2');
  const r3 = byId(doc, 'r3');
  const r4 = byId(doc, 'r4');
  assert.equal(Forms.labelControl(doc.body.children[0].children[0], doc), r1);
  assert.equal(Forms.labelControl(doc.body.children[1].children[1], doc), r4);
  assert.equal(Forms.activate(r2, doc), true);
  assert.equal(r1._checked, false);
  assert.equal(r2._checked, true);
  assert.equal(r3._checked, true);
  assert.equal(Forms.activate(r4, doc), true);
  assert.equal(r4._checked, true);
}

// tabindex 正数优先、自然顺序其次；隐藏/禁用/负 tabindex 被跳过。
{
  const doc = parseHTML('<input id="a" tabindex="3"><input id="b"><input id="c" tabindex="1"><input id="d" disabled><input id="e" hidden><input id="f" tabindex="-1">');
  const order = Forms.focusables(doc).map((el) => el.attributes.id);
  assert.equal(JSON.stringify(Array.from(Forms.focusables(doc), (el) => el.attributes.id)), JSON.stringify(['c', 'a', 'b']));
}

// successful controls、重复名称、选项、submitter 与 form* 覆盖属性。
{
  const doc = parseHTML('<form id="f" action="/search?old=1" method="get"><input name="q" value="春 天"><input name="q" value="第二"><input type="checkbox" name="flag" value="yes" checked><input type="checkbox" name="no" checked disabled><input type="radio" name="r" value="one"><input type="radio" name="r" value="two" checked><select name="kind" multiple><option value="a" selected>A</option><option value="b" selected>B</option></select><textarea name="memo">a\nb</textarea><button id="s" name="submit" value="go" formaction="/override" formmethod="post" formenctype="application/x-www-form-urlencoded">Go</button></form>');
  Forms.initialize(doc);
  const form = formById(doc, 'f');
  const submitter = byId(doc, 's');
  const request = Forms.buildSubmission(form, submitter, doc, 'https://example.test/base/page');
  assert.equal(request.valid, true);
  assert.equal(request.method, 'POST');
  assert.equal(request.url, 'https://example.test/override');
  assert.equal(request.headers['Content-Type'], 'application/x-www-form-urlencoded;charset=UTF-8');
  assert.equal(request.body, 'q=%E6%98%A5+%E5%A4%A9&q=%E7%AC%AC%E4%BA%8C&flag=yes&r=two&kind=a&kind=b&memo=a%0D%0Ab&submit=go');
  assert.equal(Forms.serialize(form, submitter, { doc }), request.body);

  const getForm = parseHTML('<form action="https://example.test/find" method="get"><input name="x" value="a+b"><input name="empty" value=""></form>');
  Forms.initialize(getForm);
  const get = Forms.buildSubmission(getForm.body || getForm, null, getForm, 'https://example.test/');
  // fallback parser puts controls under body; locate their owner for an explicit form.
  const actualForm = (() => { let f; const visit = (n) => { if (!n || f) return; if (n.nodeType === 1 && n.tagName === 'form') f = n; (n.children || []).forEach(visit); }; visit(getForm); return f; })();
  const getRequest = Forms.buildSubmission(actualForm, null, getForm, 'https://example.test/');
  assert.equal(getRequest.url, 'https://example.test/find?x=a%2Bb&empty=');
  assert.equal(get.url, 'https://example.test/');
}

// required：提交阻断并返回首个 invalid；novalidate 可跳过检查。
{
  const doc = parseHTML('<form id="f"><input id="required" name="q" required><input type="radio" name="r" required><input type="radio" name="r"><button id="go" type="submit">Go</button></form>');
  Forms.initialize(doc);
  const form = formById(doc, 'f');
  const invalid = Forms.buildSubmission(form, byId(doc, 'go'), doc, 'https://example.test/');
  assert.equal(invalid.valid, false);
  assert.equal(invalid.invalid[0], byId(doc, 'required'));
  assert.equal(invalid.validation.firstInvalid, byId(doc, 'required'));
  form.attributes.novalidate = '';
  assert.equal(Forms.buildSubmission(form, byId(doc, 'go'), doc, 'https://example.test/').valid, true);
}

// snapshot/restore 可在替换后按 id/name 回放 current value、selection、checked、option。
{
  const doc = parseHTML('<form><input id="q" name="q" value="a"><input id="c" type="checkbox" checked><select id="s" name="s"><option value="1" selected>一</option><option value="2">二</option></select></form>');
  Forms.initialize(doc);
  const q = byId(doc, 'q');
  const c = byId(doc, 'c');
  const s = byId(doc, 's');
  q._value = 'saved'; q._selectionStart = 1; q._selectionEnd = 3;
  c._checked = false;
  s.children[1]._selected = true; s.children[0]._selected = false;
  const state = Forms.snapshot(doc);
  assert.doesNotThrow(() => JSON.stringify(state));
  const serializedState = JSON.parse(JSON.stringify(state));
  const replacement = parseHTML('<form><input id="q" name="q" value="new"><input id="c" type="checkbox" checked><select id="s" name="s"><option value="1" selected>一</option><option value="2">二</option></select></form>');
  Forms.restore(replacement, serializedState);
  assert.equal(Forms.textValue(byId(replacement, 'q')), 'saved');
  assert.equal(byId(replacement, 'q')._selectionStart, 1);
  assert.equal(byId(replacement, 'c')._checked, false);
  assert.equal(Forms.textValue(byId(replacement, 's')), '2');
}

console.log('M2 forms unit: PASS');
