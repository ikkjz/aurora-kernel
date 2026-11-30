#!/usr/bin/env node
// 无浏览器/真实时钟。C++ 单文件测试输出串行格式，再经过真实 kernel.js 解码器。
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import vm from 'node:vm';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
let passed = 0;
function test(name, fn) { fn(); passed++; console.log('PASS ' + name); }
function plain(value) { return JSON.parse(JSON.stringify(value)); }
function close(a, b, epsilon = 1e-6) { assert.ok(Math.abs(a - b) <= epsilon, `${a} != ${b}`); }
function byId(doc, id) {
  const queue = [doc.documentElement];
  while (queue.length) { const el = queue.shift(); if (el.attributes && el.attributes.id === id) return el; queue.push(...el.children || []); }
  throw new Error('missing #' + id);
}
function context(kernel) {
  const c = vm.createContext({ console, performance: { now: () => 0 }, TextEncoder, TextDecoder, URL, Aurora: {}, ...(kernel ? { AuroraKernel: kernel } : {}) });
  c.window = c;
  for (const file of ['entities', 'html-parser', 'selectors', 'css-parser', 'style', 'timeline']) vm.runInContext(readFileSync(join(root, 'js', file + '.js'), 'utf8'), c, { filename: file + '.js' });
  return c;
}
const c = context();
const { CSS, Style, Timeline: T, HTML } = c.Aurora;
const timing = { duration: 1000, delay: 0, iterations: 1, direction: 'normal', fillMode: 'both', easing: 'linear', playState: 'running' };
const fixture = `
@KEYFRAMES fade { from, 25% { opacity:0; color:red } 50% { opacity:.5 }
  50% { transform:translate(50px, 10px); opacity:.75 !important }
  to { opacity:1; color:blue; transform:translate(100px, 20px) }
  -2%, 101%, broken { opacity:1 } 75% { opacity:0 !important } }
@media (min-width:600px) { @keyframes nested { 0% { opacity:0 } 100% { opacity:1 } } }
@media (max-width:100px) { @keyframes fade { to { opacity:.2 } } }
@supports (display:block) { @-webkit-keyframes "prefixed" { from { color:#fff } to { color:#000 } } }
div { animation:fade 2s linear -100ms 2 alternate both paused, nested 1s; pointer-events:none }
`;
const parsed = CSS.parseJs(fixture);

test('parser retains keyframe groups, duplicate offsets, ignores important/invalid offsets', () => {
  const r = parsed[0];
  assert.equal(r.type, 'keyframes'); assert.equal(r.name, 'fade');
  assert.deepEqual(plain(r.keyframes[0].offsets), [0, .25]);
  assert.equal(r.keyframes.length, 4);
  assert.equal(r.keyframes[2].declarations.length, 1);
  const map = Style.collectKeyframes([parsed], { width: 800, height: 600 });
  assert.deepEqual(Array.from(map.keys()), ['fade', 'nested', 'prefixed']);
  assert.equal(map.get('fade').keyframes.length, 4);
});

test('legacy WASM explicit fallback does not call parser or lose nested keyframes', () => {
  let calls = 0;
  const legacy = context({ cssParse() { calls++; return []; } });
  const rules = legacy.Aurora.CSS.parse(fixture);
  assert.equal(calls, 0); assert.equal(rules[0].type, 'keyframes');
  assert.deepEqual(plain(legacy.Aurora.CSS.getParseState()), {
    backend: 'js', fallbackUsed: true, reason: 'wasm-keyframes-unsupported', keyframes: true, wasmKeyframes: false
  });
  legacy.Aurora.CSS.parse('div{opacity:1}'); assert.equal(calls, 1);
});

// 只编译 css.cpp 到临时本机小工具，不构建应用、不改 assets/kernel.wasm。
const scratch = mkdtempSync(join(tmpdir(), 'aurora-timeline-'));
try {
  const driver = join(scratch, 'parser.cpp');
  const exe = join(scratch, 'parser');
  writeFileSync(driver, `#include <cstdio>\n#include <vector>\n#include ${JSON.stringify(join(root, 'kernel/src/css.cpp'))}\nextern "C" { unsigned char __heap_base = 0; }\nint main() {
    std::vector<uint8_t> input; int ch; while ((ch = getchar()) != EOF) input.push_back((uint8_t)ch);
    std::vector<uint8_t> clean(input.size() + 1), output(input.size() * 32 + 65536);
    uint32_t n = stripComments(input.data(), (uint32_t)input.size(), clean.data());
    Out out = { output.data(), (uint32_t)output.size(), 0, false }; out.u32(0);
    uint32_t order = 0; uint32_t count = emitRules(clean.data(), n, 0, &order, out);
    out.patchU32(0, count); if (out.ovf) return 3;
    fwrite(output.data(), 1, out.pos, stdout); return 0;
  }\n`);
  const compile = spawnSync(process.env.CXX || 'c++', ['-std=c++17', '-I' + join(root, 'kernel/include'), driver, '-o', exe], { encoding: 'utf8' });
  assert.equal(compile.status, 0, compile.stderr || String(compile.error));
  const native = (text) => {
    const r = spawnSync(exe, [], { input: text, maxBuffer: 4 * 1024 * 1024 });
    assert.equal(r.status, 0, String(r.stderr)); return r.stdout;
  };
  const memory = new WebAssembly.Memory({ initial: 64 });
  let capabilities = 1;
  let cssText = '';
  const ex = {
    memory, aurora_kernel_version: () => 1, aurora_self_check: () => (28 << 20) | (40 << 10) | 44,
    aurora_css_ready: () => 1, aurora_css_capabilities: () => capabilities,
    aurora_css_parse(input, len, output, capacity) {
      cssText = new TextDecoder().decode(new Uint8Array(memory.buffer, input, len));
      const encoded = native(cssText);
      if (encoded.length > capacity) return 0;
      new Uint8Array(memory.buffer).set(encoded, output); return encoded.length;
    }
  };
  const bridge = context();
  bridge.WebAssembly = { instantiate: async () => ({ instance: { exports: ex } }) };
  bridge.XMLHttpRequest = class {
    open() {} send() { this.response = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]).buffer; this.onload(); }
  };
  vm.runInContext(readFileSync(join(root, 'js/kernel.js'), 'utf8'), bridge);
  await bridge.AuroraKernel.load();
  test('native C++ serialization / actual JS WASM decoder keyframe parity', () => {
    assert.equal(bridge.AuroraKernel.cssCapabilities().keyframes, true);
    assert.deepEqual(plain(bridge.Aurora.CSS.parse(fixture)), plain(parsed));
    assert.equal(bridge.Aurora.CSS.getParseState().backend, 'wasm');
    assert.equal(cssText, fixture);
    assert.equal(bridge.AuroraKernel.getState().cssKeyframes, true);
  });
  test('capability removal rejects direct bridge parse and triggers reported JS fallback', () => {
    capabilities = 0;
    assert.equal(bridge.AuroraKernel.cssParse(fixture), null);
    assert.deepEqual(plain(bridge.Aurora.CSS.parse(fixture)), plain(parsed));
    assert.equal(bridge.Aurora.CSS.getParseState().reason, 'wasm-keyframes-unsupported');
  });
} finally { rmSync(scratch, { recursive: true, force: true }); }

const bundled = context();
const wasmBytes = readFileSync(join(root, 'assets/kernel.wasm'));
bundled.WebAssembly = WebAssembly;
bundled.XMLHttpRequest = class {
  open() {} send() { this.response = wasmBytes.buffer.slice(wasmBytes.byteOffset, wasmBytes.byteOffset + wasmBytes.byteLength); this.onload(); }
};
vm.runInContext(readFileSync(join(root, 'js/kernel.js'), 'utf8'), bundled);
await bundled.AuroraKernel.load();
test('bundled WASM negotiates actual capabilities and preserves keyframes through its compatible path', () => {
  assert.equal(bundled.AuroraKernel.getState().cssReady, true);
  const rules = bundled.Aurora.CSS.parse(fixture);
  assert.deepEqual(plain(rules), plain(parsed));
  const hasKeyframes = bundled.AuroraKernel.cssCapabilities().keyframes;
  assert.equal(rules.parseInfo.backend, hasKeyframes ? 'wasm' : 'js');
  assert.equal(rules.parseInfo.reason, hasKeyframes ? '' : 'wasm-keyframes-unsupported');
});

test('computed animation shorthand, list cycling, cascade order, defaults and pointer inheritance', () => {
  const doc = HTML.parse('<div id="parent"><span id="child">text</span><b id="own">own</b></div>');
  const sheets = [CSS.parseJs(fixture + '\n#child { animation-duration:3s; animation-name:fade,nested,third; animation-fill-mode:forwards } #own {pointer-events:auto;animation-name:nested; animation:fade 1s linear }')];
  const result = Style.computeAll(doc, sheets, { width: 800, height: 600 });
  const div = byId(doc,'parent'), child = byId(doc,'child');
  assert.equal(div._style.animations[0].duration, 2000);
  assert.equal(div._style.animations[0].iterations, 2);
  assert.equal(div._style.animations[0].delay, -100);
  assert.equal(div._style.animations[0].direction, 'alternate');
  assert.equal(div._style.animations[0].playState, 'paused');
  assert.equal(child._style.animations.length, 3);
  assert.equal(child._style.animations[2].duration, 3000);
  assert.equal(child._style.pointerEvents, 'none');
  assert.equal(byId(doc,'own')._style.pointerEvents, 'auto');
  assert.equal(byId(doc,'own')._style.animations[0].name, 'fade');
  assert.equal(result.animationElements.length, 3);
  assert.equal(Style.defaultStyle().animations.length, 0);
});

test('sample delay, exact midpoint/end, negative delay and zero duration', () => {
  const a = { ...timing, delay: 200 };
  assert.equal(T.sample(a, 0).phase, 'before'); assert.equal(T.sample(a, 0).progress, 0);
  assert.equal(T.sample(a, 200).progress, 0); assert.equal(T.sample(a, 700).progress, .5);
  assert.equal(T.sample(a, 1200).progress, 1); assert.equal(T.sample(a, 1200).active, false);
  assert.equal(T.sample({ ...timing, delay: -500 }, 0).progress, .5);
  assert.equal(T.sample({ ...timing, duration: 0 }, 0).progress, 1);
  assert.equal(T.sample({ ...timing, duration: 0, iterations: Infinity }, 0).active, false);
});

test('iterations, fractional endpoints, reverse and alternate directions', () => {
  assert.equal(T.sample({ ...timing, direction: 'reverse' }, 250).progress, .75);
  assert.equal(T.sample({ ...timing, iterations: 2, direction: 'alternate' }, 1250).progress, .75);
  assert.equal(T.sample({ ...timing, iterations: 2, direction: 'alternate' }, 2000).progress, 0);
  assert.equal(T.sample({ ...timing, iterations: 2, direction: 'alternate-reverse' }, 1250).progress, .25);
  assert.equal(T.sample({ ...timing, iterations: 2.5 }, 2500).progress, .5);
  assert.equal(T.sample({ ...timing, iterations: Infinity }, 100000).active, true);
  assert.equal(T.sample({ ...timing, iterations: 0 }, 0).active, false);
});

test('fill modes before/after and play-state sampling', () => {
  for (const fillMode of ['none', 'backwards', 'forwards', 'both']) {
    assert.equal(T.sample({ ...timing, delay: 100, fillMode }, 0).applies, ['backwards', 'both'].includes(fillMode));
    assert.equal(T.sample({ ...timing, fillMode }, 1000).applies, ['forwards', 'both'].includes(fillMode));
  }
  assert.equal(T.sample({ ...timing, playState: 'paused' }, 200).active, false);
});

test('linear / cubic and actual CSS step timing boundary behavior', () => {
  assert.equal(T.ease('linear', .5), .5); close(T.ease('ease-in-out', .5), .5);
  assert.equal(T.ease('step-start', 0), 1); assert.equal(T.ease('step-end', .99), 0);
  assert.equal(T.ease('step-end', 1), 1); assert.equal(T.ease('steps(4,end)', .49), .25);
  assert.equal(T.ease('steps(4,start)', 0), .25); assert.equal(T.ease('steps(4,end)', .5, true), .25);
  assert.equal(T.ease('steps(4,jump-none)', .5), 2 / 3);
  assert.equal(T.ease('steps(4,jump-both)', 0), .2);
  close(T.ease('cubic-bezier(0,0,0,1)', .125), .5, 1e-6);
});

test('color, alpha-premultiplication, number, px and percent interpolation', () => {
  assert.equal(T.mix('red', 'blue', .5), 'rgba(128,0,128,1)');
  assert.equal(T.mix('transparent', 'red', .5), 'rgba(255,0,0,0.5)');
  assert.equal(T.mix('0px', '100px', .5), '50px'); assert.equal(T.mix('0px', '100%', .5), '50%');
  assert.equal(T.mix(0, 1, .5), .5);
});

function scene(animation = 'fade 1s linear both', extra = '') {
  const doc = HTML.parse('<div id="target">text</div>');
  const sheets = [CSS.parseJs(`@keyframes fade { from {opacity:0;transform:translate(0px,0px);color:red} to {opacity:1;transform:translate(100px,20px);color:blue} }
    #target {opacity:.2;color:green;animation:${animation}} ${extra}`)];
  const recalc = () => Style.computeAll(doc, sheets, { width: 800, height: 600 });
  let now = 0;
  const runtime = new T.Runtime({ viewport: { width: 800, height: 600 } }, { clock: () => now, reducedMotion: false });
  const el = byId(doc,'target');
  return { doc, sheets, recalc, runtime, el, time: n => { now = n; } };
}

test('runtime fake clock start/midpoint/end, paint-only, final no-wakeup and no drift', () => {
  const s = scene(); let r = s.runtime.sync(s.doc, s.recalc(), s.sheets);
  assert.equal(s.el._style.opacity, 0); assert.equal(r.active, true); assert.equal(r.layout, false);
  s.time(500); r = s.runtime.tick(); assert.equal(s.el._style.opacity, .5);
  assert.equal(s.el._style.translate.x, '50px'); assert.equal(s.el._style.color, 'rgba(128,0,128,1)');
  s.time(1000); r = s.runtime.tick(); assert.equal(s.el._style.opacity, 1); assert.equal(r.active, false); assert.equal(r.changed, true);
  assert.equal(s.runtime.tick(1100).changed, false); assert.equal(s.runtime.hasActive(), false);
  s.runtime.sync(s.doc, s.recalc(), s.sheets, 1200); assert.equal(s.el._style.opacity, 1); assert.equal(s.runtime.active, false);
});

test('runtime hidden-tab pause freezes phase and resume shifts clock, no timer APIs needed', () => {
  const s = scene(); s.runtime.sync(s.doc, s.recalc(), s.sheets, 0);
  s.runtime.pause(250); assert.equal(s.el._style.opacity, .25);
  assert.equal(s.runtime.tick(2000).active, false); assert.equal(s.el._style.opacity, .25);
  s.runtime.resume(2250); assert.equal(s.el._style.opacity, .25); assert.equal(s.runtime.active, true);
  s.runtime.tick(2500); assert.equal(s.el._style.opacity, .5);
});

test('CSS paused state survives style refresh, resumes without jumping, can pause again', () => {
  const s = scene('fade 1s linear both paused');
  s.runtime.sync(s.doc, s.recalc(), s.sheets, 0); s.runtime.tick(500); assert.equal(s.el._style.opacity, 0); assert.equal(s.runtime.active, false);
  s.el.attributes.style = 'animation-play-state:running';
  s.runtime.sync(s.doc, s.recalc(), s.sheets, 500); s.runtime.tick(750); assert.equal(s.el._style.opacity, .25);
  s.el.attributes.style = 'animation-play-state:paused';
  s.runtime.sync(s.doc, s.recalc(), s.sheets, 750); s.runtime.tick(2000); assert.equal(s.el._style.opacity, .25);
});

test('cancel restores underlying values including null translate; no restart on unrelated sync', () => {
  const s = scene(); s.runtime.sync(s.doc, s.recalc(), s.sheets, 0); s.runtime.tick(500);
  const r = s.runtime.cancel(s.el, 'fade');
  assert.equal(r.active, false); assert.equal(s.el._style.opacity, .2); assert.equal(s.el._style.translate, null);
  for (const t of [600, 700]) { s.runtime.sync(s.doc, s.recalc(), s.sheets, t); assert.equal(s.runtime.active, false); }
  s.el.attributes.style = 'animation:none'; s.runtime.sync(s.doc, s.recalc(), s.sheets, 800);
  s.el.attributes.style = ''; s.runtime.sync(s.doc, s.recalc(), s.sheets, 900); assert.equal(s.el._style.opacity, 0);
});

test('interruption removes old effect; replacing name starts new track; reset releases document', () => {
  const s = scene(); s.runtime.sync(s.doc, s.recalc(), s.sheets, 0); s.runtime.tick(500);
  s.el.attributes.style = 'animation:none'; s.runtime.sync(s.doc, s.recalc(), s.sheets, 500);
  assert.equal(s.el._style.opacity, .2); assert.equal(s.runtime.active, false);
  s.el.attributes.style = 'animation:other 1s linear both';
  s.sheets.push(CSS.parseJs('@keyframes other {from{opacity:1}to{opacity:0}}'));
  s.runtime.sync(s.doc, s.recalc(), s.sheets, 600); assert.equal(s.el._style.opacity, 1);
  s.runtime.tick(1100); assert.equal(s.el._style.opacity, .5);
  s.runtime.reset(); assert.equal(s.el._style.opacity, .2); assert.equal(s.runtime.doc, null); assert.equal(s.runtime.records.size, 0);
});

test('implicit endpoints and duplicate offsets merge by property, keyframe easing', () => {
  const base = Style.defaultStyle(); base.opacity = .2;
  const rule = CSS.parseJs('@keyframes x{50%{opacity:.6} 50%{color:red} 0%{animation-timing-function:steps(2,end)}100%{color:blue}}')[0];
  const tracks = T.buildTracks(rule, base, { width: 800, height: 600 });
  assert.equal(T.sampleTracks(tracks, timing, T.sample(timing, 250)).opacity, .4);
  assert.equal(T.sampleTracks(tracks, timing, T.sample(timing, 750)).opacity, .4);
  const steps = CSS.parseJs('@keyframes x{from{opacity:0;animation-timing-function:steps(2,end)}to{opacity:1}}')[0];
  assert.equal(T.sampleTracks(T.buildTracks(steps, base), timing, T.sample(timing, 250)).opacity, 0);
});

test('animation precedence: later animation wins, important blocks, transitions can overlay', () => {
  const s = scene('fade 1s linear both, other 1s linear both', '@keyframes other{from{opacity:.4}to{opacity:.8}} #target{color:green!important}');
  s.runtime.sync(s.doc, s.recalc(), s.sheets, 0); s.runtime.tick(500);
  close(s.el._style.opacity, .6); assert.equal(s.el._style.color, '#008000');
  s.el._style.opacity = .9; assert.equal(s.el._style.opacity, .9); // 宿主 transition 在 animation 后写入。
  const blocked = scene('fade 1s linear both', '#target{opacity:.3!important}');
  blocked.runtime.sync(blocked.doc, blocked.recalc(), blocked.sheets, 0); blocked.runtime.tick(500); assert.equal(blocked.el._style.opacity, .3);
});

test('reduced motion finishes finite and infinite effects deterministically without wakeups', () => {
  const s = scene('fade 1s linear infinite both'); s.runtime.reducedMotion = true;
  const r = s.runtime.sync(s.doc, s.recalc(), s.sheets, 0);
  assert.equal(s.el._style.opacity, 1); assert.equal(r.active, false); assert.equal(s.runtime.tick(99999).changed, false);
  assert.equal(T.sample({ ...timing, iterations: Infinity }, 0, true).progress, 1);
  assert.equal(T.sample({ ...timing, fillMode: 'none' }, 0, true).applies, false);
});

test('display:none ancestor prevents active work, detached old document cannot keep tracks', () => {
  const s = scene(); s.doc.documentElement.attributes.style = 'display:none';
  assert.equal(s.runtime.sync(s.doc, s.recalc(), s.sheets, 0).active, false);
  s.doc.documentElement.attributes.style = ''; s.runtime.sync(s.doc, s.recalc(), s.sheets, 0);
  const other = scene(); s.runtime.sync(other.doc, other.recalc(), other.sheets, 200);
  assert.equal(s.el._style.opacity, .2); assert.equal(s.runtime.doc, other.doc);
});

test('zero-duration delay, no-fill cleanup, percent translation and clock monotonicity', () => {
  const zero = scene('fade 0s linear 100ms both');
  zero.runtime.sync(zero.doc, zero.recalc(), zero.sheets, 0);
  assert.equal(zero.el._style.opacity, 0); assert.equal(zero.runtime.active, true);
  zero.runtime.tick(100); assert.equal(zero.el._style.opacity, 1); assert.equal(zero.runtime.active, false);
  assert.equal(T.sample({ ...timing, duration: 0, iterations: Infinity }, 0).progress, 1);
  const s = scene('fade 1s linear');
  s.sheets.push(CSS.parseJs('@keyframes fade{from{opacity:0;transform:translate(0% 0%)}to{opacity:1;transform:translate(100% 50%)}}'));
  s.runtime.sync(s.doc, s.recalc(), s.sheets, 0); s.runtime.tick(500);
  assert.equal(s.el._style.translate.x, '50%'); assert.equal(s.el._style.translate.y, '25%');
  s.runtime.tick(250); assert.equal(s.el._style.opacity, .5);
  s.runtime.tick(1000); assert.equal(s.el._style.opacity, .2); assert.equal(s.el._style.translate, null);
});

test('duplicate animation names preserve CSS matching order across paused/running changes', () => {
  const s = scene('fade 1s linear both paused, fade 1s linear both');
  s.runtime.sync(s.doc, s.recalc(), s.sheets, 0); s.runtime.tick(500);
  s.el.attributes.style = 'animation-play-state:running,paused';
  s.runtime.sync(s.doc, s.recalc(), s.sheets, 500);
  assert.equal(s.el._style.opacity, .5);
  s.runtime.tick(750); assert.equal(s.el._style.opacity, .5);
  assert.equal(s.runtime.records.get(s.el).tracks[0].frozen, 500);
  assert.equal(s.runtime.records.get(s.el).tracks[1].paused, 500);
});

test('host pause and CSS pause compose without jumps through style recalculation', () => {
  const s = scene(); s.runtime.sync(s.doc, s.recalc(), s.sheets, 0);
  s.el.attributes.style = 'animation-play-state:paused';
  s.runtime.sync(s.doc, s.recalc(), s.sheets, 200);
  s.runtime.pause(300); s.runtime.resume(1300);
  assert.equal(s.el._style.opacity, .2);
  s.el.attributes.style = 'animation-play-state:running';
  s.runtime.sync(s.doc, s.recalc(), s.sheets, 1400); s.runtime.tick(1500);
  close(s.el._style.opacity, .3);
});

test('reduced-motion media preference works in JS and bypasses static WASM defaults', () => {
  const pref = context({ mediaMatches: () => false });
  pref.matchMedia = () => ({ matches: true });
  assert.equal(pref.Aurora.CSS.matchesMedia('(prefers-reduced-motion: reduce)', { width: 800, height: 600 }), true);
  assert.equal(pref.Aurora.CSS.matchesMedia('(prefers-reduced-motion: reduce)', { width: 800, height: 600, reducedMotion: false }), false);
  const rules = pref.Aurora.CSS.parseJs('@media(prefers-reduced-motion:reduce){@keyframes quiet{to{opacity:1}}}');
  assert.equal(pref.Aurora.Style.collectKeyframes([rules], { width: 800, height: 600 }).has('quiet'), true);
});

console.log(JSON.stringify({ suite: 'M2-10 timeline-unit', passed, failed: 0, clock: 'injected', parserParity: 'native C++ serialized bytes + production JS WASM decoder; bundled WASM capability negotiation + fallback', appBuild: false }));
