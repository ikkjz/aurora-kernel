#!/usr/bin/env node
// 从 WPT 上游拉取静态 reftest 用例（无 JS 依赖），生成 manifest.wpt.json。
// 只处理 test + ref 成对的 .html；页面含 <script> 的用例跳过（自研内核无持续 JS 运行时）。
//
// 用法：
//   node tools/wpt-fetch.mjs --modules css/css-flexbox,css/css-grid,css/css-tables,css/css-position --per-module 15

import { mkdir, writeFile, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const CACHE = path.join(ROOT, "tests/wpt/cache");
const MANIFEST = path.join(ROOT, "tests/wpt/manifest.wpt.json");
const API = "https://api.github.com/repos/web-platform-tests/wpt/contents/";
const RAW = "https://raw.githubusercontent.com/web-platform-tests/wpt/master/";

const argv = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};

const modules = arg("modules", "css/css-flexbox,css/css-grid,css/css-tables,css/css-position").split(",").filter(Boolean);
const perModule = Number(arg("per-module", "15"));
const timeoutMs = Number(arg("timeout", "30000"));

async function fetchWithTimeout(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function listDir(modulePath) {
  const res = await fetchWithTimeout(API + modulePath + "?ref=master", {
    headers: { "User-Agent": "aurora-wpt-fetch", Accept: "application/vnd.github+json" }
  });
  if (!res.ok) throw new Error(`list ${modulePath}: HTTP ${res.status}`);
  return res.json();
}

async function download(relPath) {
  const target = path.join(CACHE, relPath);
  if (existsSync(target)) return "cached";
  const res = await fetchWithTimeout(RAW + relPath);
  if (!res.ok) return `HTTP ${res.status}`;
  const buffer = Buffer.from(await res.arrayBuffer());
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, buffer);
  return "ok";
}

function hasScript(text) {
  return /<script[\s>]/i.test(text);
}

const results = [];
const skipped = [];

for (const modulePath of modules) {
  let entries;
  try {
    entries = await listDir(modulePath);
  } catch (error) {
    console.error(`SKIP ${modulePath}: ${error.message}`);
    skipped.push({ module: modulePath, reason: error.message });
    continue;
  }
  const names = new Set(entries.filter((e) => e.type === "file").map((e) => e.name));
  const pairs = entries
    .filter((e) => e.type === "file" && /\.html?$/i.test(e.name))
    .map((e) => e.name)
    .filter((name) => !/-ref\.html?$/i.test(name))
    .map((name) => ({ test: name, ref: name.replace(/\.html?$/i, "-ref.html") }))
    .filter((pair) => names.has(pair.ref));

  console.log(`${modulePath}: ${pairs.length} candidate ref pairs`);
  let taken = 0;
  for (const pair of pairs) {
    if (taken >= perModule) break;
    const testRel = `${modulePath}/${pair.test}`;
    const refRel = `${modulePath}/${pair.ref}`;
    const testStatus = await download(testRel);
    if (testStatus.startsWith("HTTP")) { skipped.push({ module: modulePath, test: testRel, reason: testStatus }); continue; }
    const testText = await readFile(path.join(CACHE, testRel), "utf8");
    if (hasScript(testText)) { skipped.push({ module: modulePath, test: testRel, reason: "script" }); continue; }
    const refStatus = await download(refRel);
    if (refStatus.startsWith("HTTP")) { skipped.push({ module: modulePath, test: refRel, reason: refStatus }); continue; }
    const refText = await readFile(path.join(CACHE, refRel), "utf8");
    if (hasScript(refText)) { skipped.push({ module: modulePath, test: refRel, reason: "script-ref" }); continue; }
    results.push({
      id: testRel.replace(/[\/.]/g, "-").replace(/-html$/, ""),
      module: modulePath.replace("css/css-", ""),
      source: "wpt",
      test: testRel,
      ref: refRel,
      threshold: 0.005,
      note: `wpt:${modulePath}`
    });
    taken += 1;
    await new Promise((resolve) => setTimeout(resolve, 80));
  }
  console.log(`${modulePath}: kept ${taken}`);
}

// Ahem 字体：WPT 布局用例常用；缺失时两侧都会回退，结论仍然可比，但字宽会不同。
for (const asset of ["fonts/ahem.css", "fonts/Ahem.ttf"]) {
  const status = await download(asset);
  console.log(`asset ${asset}: ${status}`);
}

const manifest = { version: 1, source: "wpt-upstream", generatedAt: new Date().toISOString(), cases: results };
await writeFile(MANIFEST, JSON.stringify(manifest, null, 2) + "\n", "utf8");
console.log(`wrote ${results.length} upstream cases -> ${MANIFEST}`);
if (skipped.length) console.log(`skipped ${skipped.length} (see tests/wpt/fetch-skips.json)`);
await writeFile(path.join(ROOT, "tests/wpt/fetch-skips.json"), JSON.stringify(skipped, null, 2) + "\n", "utf8");
