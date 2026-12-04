# M5 Tasks — 兼容与质量收口

> 范围：仅 macOS 外壳与共享渲染内核。iOS、Windows 不构建、不验证、不纳入验收。
> 前置：M1–M4 由其他实现方负责，本里程碑不回改其渲染能力，只在其产物之上做兼容度量、隔离与容错。
> 状态：本文件是实现规格。任务复选框只在实际跑通并归档证据后勾选；创建文档本身不构成完成证据。

## 1. 里程碑契约

### 目标

用可复现的数字回答四个问题：

1. 自研内核能通过多少静态标准用例（WPT 子集）。
2. 能成功渲染多少个真实站点（站点矩阵）。
3. 单个页面的渲染宿主崩溃时，影响面是否被限制在一个标签内（标签级隔离）。
4. 崩溃后能否恢复地址、滚动与可用状态，且不进入崩溃循环（崩溃恢复）。

M5 不新增 CSS/布局/绘制能力。任何为提高通过率而改渲染语义的改动都不属于本里程碑。

### 已确认决策（2026-12-01）

| 决策 | 结论 |
|---|---|
| WPT 来源 | 真实 WPT 静态 reftest 为子集主体 + 自建用例补齐已知弱项 |
| 隔离档位 | 标签级 `WKProcessPool` 隔离，**默认仍共享**，通过开关启用 |
| 站点规模 | 先 P0 20 个出达标数据，再全量 100 个出覆盖面 |

### In scope

- `webViewWebContentProcessDidTerminate` 真实崩溃路径与恢复策略。
- 页面健康状态、崩溃计数、退避、熔断、可观测事件。
- 标签级进程池与 ephemeral 数据存储（开关控制）。
- WPT reftest 子集：清单、抓取、渲染、像素比对、分类报告。
- 站点矩阵：分层清单、逐站点采集、失败分类、覆盖率汇总。
- 内存与崩溃基线：50 标签压力、恢复后内存、与 1.3.0 基线对比。
- 统一报告 `aurora.m5.v1` 与 `M5-REPORT.md`。

### Out of scope

- 完整 WPT 认证；testharness.js 驱动的 JS 用例（自研内核无持续 JS 运行时）。
- 内核与页面脚本彻底分进程（需拆分隐藏 iframe 沙箱为独立 WebView/XPC）。
- M3 的 QuickJS/DOM 绑定、M4 的图形能力扩展。
- 站点特判、按域名改写渲染行为。
- iOS / Windows 的任何构建或验证。

### 交付规则

六项任务构成一个批次：先完成可确定性验证的隔离与恢复，再跑 WPT 与站点矩阵，最后统一出报告。任一项未跑通时，报告中标记该维度为 `failed` 或 `not-tested`，不得用其他维度的数据代替。

## 2. 任务索引

| ID | 任务 | 主要文件 | 状态 |
|---|---|---|---|
| M5-01 | 崩溃恢复与页面健康监控 | `macapp/M5Health.swift`、`macapp/BrowserTab.swift`、`macapp/BrowserWindowController.swift` | Done（shared/per-tab 各 10/10，中位 1.7s/2.2s） |
| M5-02 | 标签级进程隔离沙箱 | `macapp/WebViewFactory.swift`、`macapp/M5Health.swift` | Done（per-tab 下 B 标签不受影响） |
| M5-03 | M5 自检运行器 | `macapp/M5Runner.swift`、`tools/m5-mac-test.py` | Done |
| M5-04 | WPT 子集与通过率 | `tests/wpt/`、`tools/wpt-discover.mjs`、`tools/wpt-run.py` | Done（43/63，整体达标；P0 模块 37/57 未达 70%） |
| M5-05 | 站点矩阵与覆盖率 | `tests/sites/matrix.json`、`tools/site-matrix.py` | Done（P0 18/20，全量 74/100） |
| M5-06 | 基线与验收报告 | `tools/m5-report.mjs`、`M5-REPORT.md` | Done（50 标签 536.7 MB，报告已生成） |

## 3. 详细任务

### M5-01 崩溃恢复与页面健康监控

**实现要点**

- 新增 `PageHealthMonitor`：记录每个标签的 `crashCount`、`lastCrashAt`、`recoveryAttempts`、`lastRecoveryURL`、`lastRecoveryScroll`、`state`（`healthy` / `recovering` / `failed`）。
- 在 `BrowserTab` 实现 `webView(_:webContentProcessDidTerminate:)`：立即置 `isLoading=false`，保存恢复快照（`sessionURL`、`scrollX/Y`、可恢复历史），然后交给恢复策略。
- 恢复策略：第 1 次崩溃立即重建 WebView 并重载；第 2 次延迟 1s；第 3 次延迟 2s；同标签连续 3 次崩溃进入 `failed`，显示本地崩溃页，不再自动重载，保留手动「重新加载」。
- 恢复成功后恢复滚动位置（复用 `restoreKernelScroll`），并清除退避计时器。
- 所有事件写入 `PageHealthMonitor.events`（有界队列，最多 200 条），供自检导出。
- 用户可见反馈：外壳 toast「页面渲染进程异常，正在恢复」，失败时错误页标题为「页面渲染进程已停止」。

**验收**

- 注入 10 次崩溃，恢复成功 ≥9 次（`AC05.1`）。
- 恢复后 URL 完全一致，滚动位置误差 ≤2px（`AC05.2`）。
- 连续 3 次崩溃同标签进入 `failed`，不再自动重载（`AC05.3`）。
- 崩溃与恢复事件条数、时间戳、结果可导出为 JSON（`AC05.4`）。

### M5-02 标签级进程隔离沙箱

**实现要点**

- `WebViewFactory` 提供 `ProcessIsolationMode`：`shared`（默认，沿用 1.3.0 单一 `WKProcessPool`）与 `per-tab`（每标签独立池）。
- 开关优先级：`AURORA_PROCESS_ISOLATION=per-tab|shared` 环境变量 > `UserDefaults` > 默认 `shared`。
- `per-tab` 模式下同时使用 `WKWebsiteDataStore.nonPersistent()`，避免跨标签共享 cookie/缓存；共享模式下保持 `.default()`。
- 进程池回收：标签关闭/休眠销毁 WebView 时释放其独立池引用，避免池泄漏。
- 隔离只改变宿主进程边界，不改变内核渲染路径与注入脚本。

**验收**

- `per-tab` 模式：标签 A 崩溃后，标签 B 仍可渲染并接受输入；影响面恒为 1（`AC05.5`）。
- `shared` 模式：同样场景下允许影响面 >1，但外壳不崩溃，其他标签可恢复（`AC05.6`）。
- 两种模式的标签均通过 `customRenderer=true` 证据检查（`AC05.7`）。
- 隔离模式的内存代价被记录，不作为默认值（`AC05.8`）。

### M5-03 M5 自检运行器

**实现要点**

- `AURORA_M5_TEST=1` 启动 `M5Runner`，不依赖 `SelfTest.swift`（该文件由 M4 并行修改）。
- 场景：
  - `isolation`：开两个标签，注入崩溃到 A，检查 B 的 `getStats()` 与点击响应。
  - `recovery`：单标签注入 3 次崩溃，验证退避、熔断、URL/滚动还原。
  - `memory`：复用 `AURORA_MEMORY_STRESS` 口径，记录恢复前后 footprint。
- 崩溃注入通过环境变量 `AURORA_M5_CRASH_INJECT=<tab-index>:<count>` 触发；注入点只调用真实的恢复入口，不伪造 WebKit 回调，报告中标注 `injected`。
- 输出 `aurora.m5.v1` JSON 到 `AURORA_M5_REPORT`，并用退出码表达结果。

**验收**

- 每个场景输出 `checks[]`，含布尔结果与证据；失败即非零退出（`AC05.9`）。
- 报告中区分 `hostType`、`isolationMode`、`injected` 与真实崩溃计数（`AC05.10`）。

### M5-04 WPT 子集与通过率

**实现要点**

- `tests/wpt/manifest.json`：每项含 `id`、`module`（flex/grid/table/position/background/overflow/text）、`test`、`ref`、`threshold`、`source`（`wpt` / `local`）、`requires`。
- `tests/wpt/fixtures/`：自建 reftest 用例，覆盖已知弱项（CJK 文本收缩、百分比定位、表格列宽、滚动容器裁剪）。
- `tools/wpt-fetch.mjs`：按 manifest 的 `wptPath` 从 WPT 仓库拉取选定文件到 `tests/wpt/cache/`（gitignore），带重试与 SHA 记录；失败不阻塞本地用例。
- `tools/wpt-run.py`：逐用例启动 Mac app 渲染 `test` 与 `ref`，截图后按通道做像素差比对（默认阈值 0.5%），超时/异常计 `error` 而非 `pass`。
- 字体：优先使用系统字体渲染两侧，避免 Ahem 依赖；无法避免的用例标记 `requires: ahem` 并单列，不计入主分母。
- 输出 `tests/wpt/report.json`：`total / passed / failed / errored / skipped`、按模块通过率、失败用例的最小差异图路径。

**验收**

- 主分母 ≥60 个用例，其中真实 WPT ≥40 个（`AC05.11`）。
- 整体通过率 ≥60%，P0（flex/grid/table/position）≥70%（`AC05.12`）。
- 每个失败用例都有模块分类与截图证据，不静默跳过（`AC05.13`）。

### M5-05 站点矩阵与覆盖率

**实现要点**

- `tests/sites/matrix.json`：`p0` 20 个（国内可达优先）、`full` 100 个（来自 `macapp/sites.txt`），每项含 `url`、`expect`（可选盒数下限）、`timeout`。
- `tools/site-matrix.py`：逐站点独立进程启动，设置 `AURORA_SELFTEST=1`、`AURORA_PROBE`、`AURORA_M5_SITE_REPORT`，采集 `boxes / nodes / sheets / loadError / wasmStatus / elapsed`。
- 失败分类：`dns`、`tls`、`timeout`、`http-4xx/5xx`、`parse-error`、`zero-boxes`、`crash`；分类依据原始错误码与日志，不猜。
- 输出 `tests/sites/report.json` 与每站点截图；汇总 P0 与全量的成功率、中位耗时、盒数分布。

**验收**

- P0 成功（无 `loadError` 且 `boxes>0`）≥16/20（`AC05.14`）。
- 全量成功 ≥70/100；不可达站点单独列为 `unreachable`，不与内核失败混算（`AC05.15`）。
- 每个失败站点有分类与证据路径（`AC05.16`）。

### M5-06 基线与验收报告

**实现要点**

- 内存基线：`AURORA_MEMORY_STRESS=50` 共享模式跑一轮，记录创建/稳定/唤醒三阶段；`per-tab` 模式跑 10 标签样本，记录单标签均值与外推值。
- 崩溃基线：每 100 次页面加载的崩溃次数、平均恢复耗时、恢复后内存倍率。
- `tools/m5-report.mjs` 聚合三份报告，生成 `M5-REPORT.md`：结论、四项指标、失败清单、与 1.3.0 基线对比、`not-tested` 列表。
- 同步 `README.md`「自检」段落与 `CHANGELOG.md`（只写实际跑通的数字）。

**验收**

- 报告中的每个数字都能追溯到 `tests/**/report.json` 或日志路径（`AC05.17`）。
- 未测项（真实 IME、真实系统崩溃、iOS/Windows）显式列在 `not-tested`（`AC05.18`）。
- 50 标签峰值内存 ≤ 594MB × 1.10（`AC05.19`）。

## 4. 指标定义

| 指标 | 定义 | 门槛 |
|---|---|---|
| WPT 通过率 | `passed / (total - skipped)`，按像素差阈值判定 | 整体 ≥60%，P0 ≥70% |
| 站点覆盖率 | `成功渲染站点 / 可达站点`；不可达单列 | P0 ≥16/20，全量 ≥70/100 |
| 崩溃影响面 | 一次崩溃导致不可用的标签数 | 隔离模式 =1 |
| 恢复成功率 | 恢复后 URL 一致且可交互的次数 / 注入次数 | ≥9/10 |
| 恢复耗时 | 崩溃回调到 `didFinish` 的墙钟时间 | 中位数 ≤5s |
| 内存基线 | 50 标签稳定后主进程 footprint + WebKit helper RSS | ≤653MB |
| 恢复后内存倍率 | 恢复后 / 崩溃前 | ≤1.2× |

## 5. 报告 schema

```json
{
  "schema": "aurora.m5.v1",
  "timestamp": "2026-12-01T21:30:00+0800",
  "host": "macOS-14.8.7-x86_64",
  "isolationMode": "shared|per-tab",
  "checks": [{ "name": "AC05.1", "passed": true, "details": {} }],
  "metrics": {
    "wpt": { "total": 0, "passed": 0, "rate": 0 },
    "sites": { "p0": { "attempted": 0, "rendered": 0 }, "full": {} },
    "isolation": { "affectedTabs": 0 },
    "recovery": { "attempts": 0, "succeeded": 0, "medianMs": 0 },
    "memory": { "liveTabs": 7, "peakMB": 0 }
  },
  "limitations": [],
  "notTested": []
}
```

## 6. 已知限制

- WPT 子集只做 test/ref 像素比对，不覆盖 JS 行为、事件、动画时序；上游清单包含少量动态脚本 reftest，但结果不等同于脚本运行时兼容性。
- 像素比对受字体渲染与抗锯齿影响，阈值无法等同上游 WPT 的严格判定。
- 崩溃注入是确定性模拟，不等同于 WebKit 真实 OOM/SIGSEGV；真实崩溃路径只保证代码存在并被调用。
- 站点可达性受本地网络与代理影响，全量 100 个的成功率不等于内核兼容率。
- 隔离模式改变进程边界，内存数字不可与共享模式直接对比。

## 7. 阻塞项

### B-01 自检高频轮询与脚本沙箱活锁（2026-12-03，已关闭）

**现象**：远程 http(s) 页面与本地含脚本页面渲染出 `0 boxes`；无脚本页面正常。

**根因**：`SelfTest.pollKernel` 原以 250ms 同步 `evaluateJavaScript` 轮询引擎就绪。沙箱 iframe 导航期间 WebKit 会暂停页面定时器，高频轮询又持续发起求值，形成活锁，使沙箱自身的 `poll/hardTimer` 无法执行。问题位于自检宿主，不在 M1–M4 的渲染语义中。

**修复**：

- 默认轮询间隔改为 1000ms，并保留 `AURORA_SELFTEST_POLL_MS` 作为有界调参入口。
- 就绪条件增加 `!e._loading`，避免沙箱刚结束、布局尚未完成时提前采样。
- 清理 `AURORA_M5_DIAG`、`AURORA_DIAG_NO_SELFTEST_POLL`、`AURORA_DIAG_ASYNC_POLL`、`AURORA_DIAG_NO_POLICY` 等诊断分支。

**复测证据**：

| 页面 | boxes | nodes | loading / busy | 结果 |
|---|---:|---:|---|---|
| 本地 `simple-script.html` | 5 | 5 | false / false | 通过，trace 含 `sandbox-end` 与 `final-end` |
| `https://example.com/` | 25 | 22 | false / false | 通过，日志出现“脚本沙箱渲染完成” |

**对 M5 的影响**：阻塞已解除，WPT 与站点矩阵可按真实结果重新验收。

## 8. 2026-12-04 最终实测

产物路径：`test-results/wpt/report.json`、`test-results/sites/report.json`、`test-results/m5/batch.json`、`test-results/memory/report.json`、`M5-REPORT.md`。

| 维度 | 实测 | 门槛 | 结论 |
|---|---:|---:|---|
| WPT 整体 | 43/63（68.25%） | ≥60% | PASS |
| WPT 规模 | 63（上游 48 / 本地 15） | ≥60，上游 ≥40 | PASS |
| WPT P0 模块 | 37/57（64.91%） | ≥70% | FAIL |
| P0 站点 | 18/20 | ≥16/20 | PASS |
| 全量站点 | 74/100（不可达 0） | ≥70/100 | PASS |
| 崩溃恢复 | shared / per-tab 各 10/10 | ≥9/10 | PASS |
| 恢复中位耗时 | shared 2609ms / per-tab 2420ms | ≤5000ms | PASS |
| 连续崩溃熔断 | 两种模式 giveUps=1 | ≥1 | PASS |
| 50 标签峰值内存 | 536.7 MB（libproc 口径，helperCount=10） | ≤653 MB | PASS |

WPT P0 模块未达标的原因是 `flexbox` 5/12 与 `grid` 8/14 的真实像素差异，属于 M1–M4 渲染能力，不在 M5 内修补。P0 站点 `gitee`、`wikipedia` 复测仍为零盒；未做站点特判。

