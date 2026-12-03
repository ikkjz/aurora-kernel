#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const context = { console, URL, performance, setTimeout, clearTimeout, Aurora: {} };
context.window = context;
vm.createContext(context);
vm.runInContext(fs.readFileSync(path.join(root, 'js/engine.js'), 'utf8'), context, { filename: 'engine.js' });
const Engine = context.Aurora.Engine;
let resolveFetch;
const fake = {
  docGen: 1, viewport: { width: 800, height: 600 }, sheets: [],
  _pendingSheets: 0, _stalledSheets: 0,
  resolveURL: value => value,
  fetchResource: () => new Promise(resolve => { resolveFetch = resolve; }),
  log: () => {}, parseSheet: text => ({ text }), registerFontFaces: () => {},
  scheduleRefresh: () => { fake.refreshes = (fake.refreshes || 0) + 1; },
  pendingSheets: Engine.prototype.pendingSheets
};
const run = Engine.prototype.loadExternalSheets.call(fake, [{ attributes: { href: '/slow.css' } }], 10);
assert.equal(fake.pendingSheets(), 1);
await run;
assert.equal(fake.pendingSheets(), 0, 'timed-out sheets must not block idle');
assert.equal(fake._stalledSheets, 1, 'timeout remains visible in evidence');
resolveFetch({ ok: true, text: () => Promise.resolve('body{color:black}') });
await new Promise(resolve => setImmediate(resolve));
await new Promise(resolve => setImmediate(resolve));
assert.equal(fake.sheets.length, 1, 'late stylesheet is applied');
assert.equal(fake.refreshes, 1, 'late stylesheet schedules a refresh');
console.log(JSON.stringify({ suite: 'M2 resource-unit', passed: 2, failed: 0,
  cases: ['timeout does not block idle', 'late sheet applies once'] }));
