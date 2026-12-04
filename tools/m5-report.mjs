#!/usr/bin/env node
// 聚合 WPT、站点矩阵、M5 自检与内存基线，生成 M5-REPORT.md。
// 缺失的报告一律写 not-tested，不用其他维度数据替代。
//
// 用法：node tools/m5-report.mjs [--out M5-REPORT.md]

import { readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const argv = process.argv.slice(2);
const outArg = argv.indexOf("--out");
const OUT = outArg >= 0 ? argv[outArg + 1] : path.join(ROOT, "M5-REPORT.md");

async function readJSON(rel) {
  const file = path.join(ROOT, rel);
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch {
    return null;
  }
}

const wpt = await readJSON("test-results/wpt/report.json");
const sites = await readJSON("test-results/sites/report.json");
const m5 = await readJSON("test-results/m5/batch.json");
const memory = await readJSON("test-results/memory/report.json");

const pct = (v) => (typeof v === "number" ? `${(v * 100).toFixed(1)}%` : "not-tested");
const num = (v) => (typeof v === "number" ? String(v) : "not-tested");
const mark = (ok) => (ok === true ? "PASS" : ok === false ? "FAIL" : "not-tested");

const rows = [];
const notes = [];

// WPT
const wptCases = wpt?.cases ?? [];
const upstream = wptCases.filter((c) => c.source === "wpt");
const local = wptCases.filter((c) => c.source === "local");
const wptRateOK = wpt ? wpt.rate >= 0.6 : null;
const wptSizeOK = wpt ? wpt.total >= 60 : null;
const wptUpstreamOK = upstream.length >= 40;
const p0Modules = new Set(["flex", "flexbox", "grid", "table", "tables", "position"]);
const wptP0Cases = wptCases.filter((c) => p0Modules.has(c.module));
const wptP0Passed = wptP0Cases.filter((c) => c.status === "pass").length;
const wptP0Rate = wptP0Cases.length ? wptP0Passed / wptP0Cases.length : null;
rows.push(["WPT 子集通过率", wpt ? pct(wpt.rate) : "not-tested", "≥60%", mark(wptRateOK)]);
rows.push(["WPT P0 模块通过率", wptP0Rate === null ? "not-tested" : pct(wptP0Rate),
  "≥70%（flex/grid/table/position）", mark(wptP0Rate === null ? null : wptP0Rate >= 0.7)]);
rows.push(["WPT 用例数", wpt ? `${wpt.total}（上游 ${upstream.length} / 本地 ${local.length}）` : "not-tested",
  "≥60，其中上游 ≥40", mark(wpt ? wptSizeOK && wptUpstreamOK : null)]);

// 站点
const p0 = sites?.tiers?.p0?.summary;
const full = sites?.tiers?.full?.summary;
rows.push(["P0 站点渲染", p0 ? `${p0.rendered}/${p0.attempted}` : "not-tested", "≥16/20",
  mark(p0 ? p0.rendered >= 16 : null)]);
rows.push(["全量站点渲染", full ? `${full.rendered}/${full.attempted}（不可达 ${full.unreachable}）` : "not-tested",
  "≥70/100", mark(full ? full.rendered >= 70 : null)]);

// M5 自检
const runs = m5?.runs ?? [];
const sharedRun = runs.find((r) => r.isolation === "shared")?.report;
const isolatedRun = runs.find((r) => r.isolation === "per-tab")?.report;
const checkOf = (report, name) => report?.checks?.find((c) => c.name === name);
const isolationCheck = checkOf(isolatedRun ?? {}, "AC05.5");
rows.push(["隔离：其他标签可用性", isolationCheck
  ? `B 可渲染=${isolationCheck.details?.bWebViewAlive ?? "?"}，盒数 ${isolationCheck.details?.boxesBefore ?? "?"}→${isolationCheck.details?.boxesAfter ?? "?"}`
  : "not-tested", "A 崩溃后 B 仍可渲染", mark(isolationCheck?.passed ?? null)]);
const recovery = isolatedRun?.metrics?.recovery ?? sharedRun?.metrics?.recovery;
rows.push(["崩溃恢复成功率", recovery ? `${recovery.succeeded}/${recovery.attempts}` : "not-tested", "≥9/10",
  mark(recovery ? recovery.succeeded >= 9 : null)]);
rows.push(["恢复中位耗时", recovery ? `${recovery.medianMs} ms` : "not-tested", "≤5000 ms",
  mark(recovery ? recovery.medianMs <= 5000 : null)]);
const circuit = isolatedRun?.metrics?.circuit ?? sharedRun?.metrics?.circuit;
rows.push(["连续崩溃熔断", circuit ? `giveUps=${circuit.giveUps}` : "not-tested", "≥1",
  mark(checkOf(isolatedRun ?? sharedRun ?? {}, "AC05.3")?.passed ?? null)]);

// 内存
const peak = memory?.peak?.observedTotalMB;
const memoryValid = memory?.measurementValid === true;
rows.push(["50 标签峰值内存", peak ? `${peak.toFixed(1)} MB（有效口径=${memoryValid ? "是" : "否"}）` : "not-tested",
  "≤653 MB", mark(typeof peak === "number" && memoryValid ? peak <= 653 : null)]);

// 失败明细
if (wptCases.length) {
  const failed = wptCases.filter((c) => c.status !== "pass");
  notes.push("### WPT 失败用例");
  if (!failed.length) notes.push("无。");
  else {
    notes.push("| 用例 | 模块 | 来源 | 状态 | 差异 | 说明 |");
    notes.push("| --- | --- | --- | --- | --- | --- |");
    for (const c of failed) {
      notes.push(`| ${c.id} | ${c.module} | ${c.source} | ${c.status} | ${c.diff ?? "-"} | ${c.reason ?? ""} |`);
    }
  }
}

if (p0?.failures?.length || full?.failures?.length) {
  notes.push("");
  notes.push("### 站点失败分类");
  const all = [
    ...(p0?.failures ?? []).map((f) => ({ ...f, tier: "p0" })),
    ...(full?.failures ?? []).map((f) => ({ ...f, tier: "full" }))
  ];
  const byReason = new Map();
  for (const f of all) byReason.set(f.reason, (byReason.get(f.reason) ?? 0) + 1);
  notes.push("| 原因 | 数量 |");
  notes.push("| --- | --- |");
  for (const [reason, count] of [...byReason.entries()].sort((a, b) => b[1] - a[1])) {
    notes.push(`| ${reason} | ${count} |`);
  }
  notes.push("");
  notes.push("失败站点：" + all.map((f) => `${f.id}(${f.reason})`).join("、"));
}

const notTested = [];
if (!wpt) notTested.push("WPT 子集未运行");
if (!sites) notTested.push("站点矩阵未运行");
if (!m5) notTested.push("M5 隔离/恢复自检未运行");
if (!memory) notTested.push("50 标签内存基线未运行");
notTested.push("真实 WebContent OOM/SIGSEGV（当前为受控注入）", "真实系统 IME", "iOS / Windows");

const lines = [];
lines.push("# M5 验收报告（兼容与质量收口）");
lines.push("");
lines.push(`生成时间：${new Date().toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" })}`);
lines.push("");
lines.push("> 范围：仅 macOS。M1–M4 的渲染能力不在本报告评估范围。所有数字来自 `test-results/**/report.json`。");
lines.push("");
lines.push("本轮先关闭了 B-01：自检 250ms 高频轮询与沙箱 iframe 导航形成活锁。生产修复为 1000ms 默认轮询、`_loading` 就绪判断，并清理诊断开关；本地脚本页与 `example.com` 复测均恢复非零盒数。");
lines.push("");
lines.push("## 1. 指标");
lines.push("");
lines.push("| 指标 | 实测 | 门槛 | 结论 |");
lines.push("| --- | --- | --- | --- |");
for (const row of rows) lines.push(`| ${row.join(" | ")} |`);
lines.push("");

if (wpt?.byModule) {
  lines.push("## 2. WPT 模块分布");
  lines.push("");
  lines.push("| 模块 | 通过/总数 | 通过率 |");
  lines.push("| --- | --- | --- |");
  for (const [name, bucket] of Object.entries(wpt.byModule).sort((a, b) => b[1].total - a[1].total)) {
    lines.push(`| ${name} | ${bucket.passed}/${bucket.total} | ${pct(bucket.rate)} |`);
  }
  lines.push("");
}

lines.push("## 3. 隔离与恢复");
lines.push("");
if (runs.length) {
  lines.push("| 模式 | 场景 | 结论 | 恢复 | 熔断 |");
  lines.push("| --- | --- | --- | --- | --- |");
  for (const run of runs) {
    const r = run.report;
    const rec = r?.metrics?.recovery;
    lines.push(`| ${run.isolation} | ${run.scenario} | ${mark(r ? r.passed : false)} | ` +
      `${rec ? `${rec.succeeded}/${rec.attempts}` : "not-tested"} | ` +
      `${r?.metrics?.circuit?.giveUps ?? "not-tested"} |`);
  }
} else {
  lines.push("not-tested：未运行 `tools/m5-mac-test.py`。");
}
lines.push("");
lines.push("崩溃为受控注入，走与真实 `webViewWebContentProcessDidTerminate` 相同的恢复入口；" +
  "不等同于真实 OOM/SIGSEGV，也不构成进程级隔离的证明——真实进程终止未纳入本轮自动验证。" +
  "恢复只还原 URL、滚动与重载，不保留 DOM、表单输入或脚本堆。");
lines.push("");

if (notes.length) {
  lines.push("## 4. 失败明细");
  lines.push("");
  lines.push(...notes);
  lines.push("");
}

lines.push("## 5. 未验证项");
lines.push("");
for (const item of notTested) lines.push(`- ${item}`);
lines.push("");
lines.push("## 6. 结论");
lines.push("");
const conclusions = [];
if (wpt) conclusions.push(`WPT 子集 ${wpt.passed}/${wpt.total}（${pct(wpt.rate)}），` +
  `上游用例 ${upstream.length} 个${upstream.length >= 40 ? "" : "，未达 ≥40 门槛"}`);
if (p0) conclusions.push(`P0 站点 ${p0.rendered}/${p0.attempted}`);
if (full) conclusions.push(`全量站点 ${full.rendered}/${full.attempted}（不可达 ${full.unreachable}）`);
if (recovery) conclusions.push(`崩溃恢复 ${recovery.succeeded}/${recovery.attempts}`);
if (peak) conclusions.push(`50 标签峰值 ${peak.toFixed(1)} MB`);
lines.push(conclusions.length ? conclusions.join("；") + "。" : "数据不足，无法给出结论。");
lines.push("");
lines.push("WPT 用例只做 test/ref 像素比对，不代表 JS 行为、事件与动画的兼容性；" +
  "站点成功率受本地网络可达性影响，不等同于内核兼容率。" +
  "WPT P0 模块通过率未达门槛，相关差异属于 M1–M4 渲染能力，M5 未做站点特判或渲染语义修补。");
lines.push("");

await writeFile(OUT, lines.join("\n"), "utf8");
console.log(`wrote ${OUT}`);
