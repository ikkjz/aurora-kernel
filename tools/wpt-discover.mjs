#!/usr/bin/env node
// 从 wpt.live 的目录索引发现静态 reftest 对，生成 manifest.wpt.json（绝对 URL）。
// 不下载仓库、不依赖 GitHub API。
//
// 用法：node tools/wpt-discover.mjs --modules css/css-flexbox,css/css-grid,css/css-tables,css/css-position,css/css-box --per-module 12

import { writeFile } from "node:fs/promises";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const argv = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};

const BASE = "https://wpt.live/";
const modules = arg("modules", "css/css-flexbox,css/css-grid,css/css-tables,css/css-position,css/css-box").split(",");
const perModule = Number(arg("per-module", "12"));
const timeoutMs = Number(arg("timeout", "25000"));

async function get(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal, headers: { "User-Agent": "aurora-m5-wpt" } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

const cases = [];
const skipped = [];

for (const modulePath of modules) {
  let html;
  try {
    html = await get(BASE + modulePath + "/");
  } catch (error) {
    console.error(`SKIP ${modulePath}: ${error.message}`);
    skipped.push({ module: modulePath, reason: error.message });
    continue;
  }
  const hrefs = [...html.matchAll(/<a href="([^"]+)">/g)].map((m) => m[1]);
  const files = new Set(hrefs.filter((h) => /\.html?$/i.test(h) && !h.includes("/")));
  const pairs = [...files]
    .filter((name) => !/-ref\.html?$/i.test(name))
    .map((name) => ({ test: name, ref: name.replace(/\.html?$/i, (ext) => `-ref${ext}`) }))
    .filter((pair) => files.has(pair.ref));

  console.log(`${modulePath}: ${files.size} files, ${pairs.length} ref pairs`);
  for (const pair of pairs.slice(0, perModule)) {
    cases.push({
      id: `${modulePath.replace(/\//g, "--")}--${pair.test.replace(/\.html?$/i, "")}`,
      module: modulePath.replace("css/css-", ""),
      source: "wpt",
      test: BASE + modulePath + "/" + pair.test,
      ref: BASE + modulePath + "/" + pair.ref,
      threshold: 0.005,
      note: `wpt.live ${modulePath}`
    });
  }
}

const manifest = {
  version: 1,
  source: "wpt.live",
  generatedAt: new Date().toISOString(),
  cases
};
await writeFile(path.join(ROOT, "tests/wpt/manifest.wpt.json"),
  JSON.stringify(manifest, null, 2) + "\n", "utf8");
await writeFile(path.join(ROOT, "tests/wpt/discover-skips.json"),
  JSON.stringify(skipped, null, 2) + "\n", "utf8");
console.log(`wrote ${cases.length} upstream cases -> tests/wpt/manifest.wpt.json`);
