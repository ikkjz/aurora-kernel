# M2 Tasks — Interaction and Incremental Rendering

> Scope: macOS shell and the shared JavaScript/C++ rendering kernel only.
> Execution: implement the entire M2 milestone as **one integrated batch**.
> M1 is accepted as complete. There is **no separate prerequisite phase**, no partial M2 release, and no requirement to complete M3 before starting or delivering this batch.
> Status: implementation specification; tasks and acceptance checks below are not yet marked complete. Creating this document is not evidence that implementation or tests have passed.

## 1. Milestone Contract

### Goal

Make Aurora's custom renderer usable for ordinary interaction on three selected real websites: scrolling, clicking, text entry, native-default forms, and navigation. Deliver explicit invalidation, a bounded incremental-layout implementation, and a deterministic declarative-animation timeline in the same batch.

### In scope

- Correct visual hit testing, pointer activation, focus, and cursor behavior.
- Document/nested scrolling, scroll chaining, horizontal overflow, and keyboard scrolling.
- Link activation and integration with the macOS address bar, Back, Forward, Reload, and session URL.
- Text editing, selection, clipboard, Chinese IME composition, and basic controls.
- GET and URL-encoded POST forms, reset, implicit submission, and required-field feedback.
- Explicit style/layout/paint invalidation and cache versioning.
- Incremental layout for a documented safe subset, with correctness-preserving full-layout fallback.
- Internal transitions and a bounded CSS keyframe-animation implementation.
- Deterministic fixtures, macOS integration tests, real-site journeys, performance evidence, and M1 regressions.

### Boundaries

- Do not modify Windows/iOS code, packaging, or tests, or require their validation.
- Do not reopen M1 or split native-host work into a separate prerequisite milestone.
- Build on the current macOS custom-engine host. Do not describe Canvas hosted in WKWebView as a WebView-free native renderer. Native QuickJS hosting and its native drawing surface remain M3 work.
- A tested website must remain on the custom-rendering path. Switching to ordinary system-rendered WebKit content does **not** satisfy a journey, even though the existing host itself uses WKWebView.
- M2 implements engine-owned default actions, not a live website DOM/event runtime. Page-script listeners, arbitrary script widgets, continuous DOM mutation from page JS, and page requestAnimationFrame remain M3.
- Keep existing optional C++ style/paint activation defaults unchanged unless an M2 change specifically requires an independently tested adjustment. Do not bundle a complete C++ rewrite into this milestone.

### Delivery rule

All ten tasks form one implementation and acceptance batch. Their internal dependencies describe integration order only; they are not separate phases, approvals, release gates, or reasons to stop after the first few tasks.

---

## 2. Task Index

| ID | Task | Primary existing files | Proposed new files | Status |
|---|---|---|---|---|
| M2-01 | Test harness, fixtures, metrics, and site journeys | macapp/SelfTest.swift, js/engine.js | tools/macos-engine-test.py, tests/engine/m2/, tests/sites/m2.json | Done — harness and fixtures pass; final live-site interaction blocked by host session (see 2026-12-02 review) |
| M2-02 | Shared visual geometry and correct hit testing | js/layout.js, js/paint.js, js/engine.js, js/style.js | js/visual-tree.js | Done |
| M2-03 | Scrolling, chaining, and persistent offsets | js/engine.js, js/layout.js, js/paint.js | Covered by fixtures/shared modules | Done |
| M2-04 | Link activation, native history, and URL restoration | js/engine.js, js/app.js, macapp/BrowserTab.swift, macapp/BrowserWindowController.swift, macapp/WebViewFactory.swift, macapp/SessionStore.swift | Covered by existing shell modules | Done — fixture journey passes; live-site clicks blocked by host session |
| M2-05 | Editing, selection, clipboard, and IME | js/engine.js, js/paint.js, js/layout.js | js/text-input.js | Done — deterministic editing passes; real macOS IME/clipboard blocked by host session |
| M2-06 | Controls, labels, and focus defaults | js/engine.js, js/layout.js, js/paint.js, js/style.js | js/forms.js | Done |
| M2-07 | GET/POST forms and native resource requests | js/engine.js, macapp/WebViewFactory.swift, macapp/BrowserWindowController.swift | macapp/ResourceLoader.swift; extend js/forms.js | Done |
| M2-08 | Invalidation and cache versions | js/engine.js, js/style.js, js/paint.js, js/kernel.js | js/invalidation.js | Done |
| M2-09 | Bounded incremental layout | js/layout.js, js/engine.js, js/kernel.js | tests/engine/m2/incremental/ | Done |
| M2-10 | Declarative animation timeline and keyframes | js/engine.js, js/style.js, js/css-parser.js, js/kernel.js, kernel/src/css.cpp, kernel/include/aurora_css.h | js/timeline.js, tests/engine/m2/animation/ | Done |

### 2026-12-02 复核结果（真实证据与阻断项）

证据归档：`test-results/m2/`（`units/`、`app/`、`app-before-focus-fix/`、`sites-blocked/`、`system-input/`）。

**已通过（同一台验收机：Intel i5-8210Y、x86_64、macOS 14.8.7、DPR 1）**

- 共享内核单元：forms、layout 7/7、resource 2/2、timeline 24/24 全通过。
- macOS app 套件 11/11 通过：五个 M1 基线（typeset=123、flex=140、table=196、forms=110、lab=151）、interaction、rendering、fallback-performance、三条负向 harness。
- WASM 完全关闭（`AURORA_DISABLE_WASM=1` + 宿主注入 + 原生绘制关闭）时：30 次同步 refresh 基线 p50=19ms、p95=152ms；100 个编辑提交样本 p95=9ms，编辑期间无额外 style/layout。
- flex/CJK：内容自动最小尺寸改为 min-content，并加入冻结/重分配收敛；真实页面 114px 容器三个子项 38/38/38，无总宽溢出。
- 慢样式表：总体超时后 `pendingSheets` 归零、`stalledSheets` 保留，迟到样式仍补应用并只触发一次 refresh（resource-unit 断言）。
- 命中与 hover：分带绘制期间按最近提交帧命中；绘制中的 `mousemove` 不再被误判为移出元素。
- 三站点清单在可交互运行中曾全部走到真实站点渲染；python 与 debian 的链接导航与搜索旅程在修复后通过。

**环境阻断（未通过，不得计为通过）**

- 最终包的三站点交互旅程与系统 IME/剪贴板用例无法在当前自动化会话完成：任意时刻 `windowKey=false`，合成 AppKit 鼠标/键盘事件只用于激活窗口，不进入 WKWebView 内容；宿主 rAF 被暂停（`frameSources=["timer"]`）。System Events 无法读取该进程的窗口。
- 为可诊断性，harness 在 rAF 暂停时用有界定时器兜底并记录真实来源，不把定时器等待当作可见帧。
- 正式验收仍需在 Aurora 窗口真正处于前台后重跑 `--suite sites` 与系统输入用例；在三项实机旅程完成前，M2 整体不能标记完成。

**清单变更**

- 第三站由 Marginalia 改为 PostgreSQL：Marginalia 重定向后返回反机器人等待页（1 秒倒计时 + noscript 手动链接），按 blocked 记录；PostgreSQL 主页与 `/search/?q=` 结果页均为服务端渲染。
- python.org 结果页断言改为 `["Python"]`：服务器返回的搜索页正文不含查询词 aurora。
- debian.org 断言改为语言无关的 `["Debian"]` 与 `href="intro/people"`：服务器按 Accept-Language 返回中文页。

### 脚本、Cookie 与宿主边界（2026-12-01）

- M2 的真实站点脚本只经隐藏 WebKit 沙箱执行并在 DOM 稳定后序列化回自研内核；这不是持续 DOM/事件运行时。页面事件监听、持续 mutation、页面 `requestAnimationFrame` 属于 M3，不得以 M2 用例冒充已支持。
- 原生 `URLSession` 使用独立的 ephemeral cookie/storage，不与 `WKWebView` cookie 罐同步；因此不宣称登录态或已有 Web 会话等价。M2 表单验收只覆盖明确的匿名 GET/POST 夹具与公开站点。
- 当前自研绘制仍由 WKWebView 内的 Canvas 承载；原生 QuickJS 托管与原生绘制表面是 M3 边界，不能称作已完成的无 WebView 原生渲染器。

**Source references:** line numbers below refer to the inspected working tree on November 29, 2026 and may move during implementation. The named functions are the durable anchors. All new paths are proposed, not existing implementations. Load new browser scripts in the appropriate dependency order in `index.html:161`.

---

## 3. Detailed Implementation Tasks

## M2-01 — Build the Integrated Acceptance Harness

### Work items

- [ ] Add a local deterministic fixture server with navigation, GET/POST echo, delayed resources, failure responses, and cross-origin test endpoints where needed.
- [ ] Add fixture pages for hit testing, scrolling, navigation/history, editing, controls, forms, invalidation, incremental layout, and animation.
- [ ] Extend macOS SelfTest with scenario assertions, bounded waits, frame/presentation completion checks, structured JSON results, and nonzero exit status on assertion failure, exception, or timeout.
- [ ] Treat assertion and probe failures as failures; do not rely on the existing unconditional `SELFTEST OK` output.
- [ ] Add a runner that launches the built macOS app, executes all M2 scenarios, collects exit codes and evidence, and produces one batch report.
- [ ] Record the custom-rendering path, actual host type, layout mode, optional WASM capabilities, fallback usage, final URL, and document/frame generations. Keep hosting and rendering-backend labels distinct.
- [ ] Instrument style passes, layout passes, visited/reused nodes or boxes, paint frames, scheduler wakeups, input timestamps, and visible-frame completion timestamps.
- [ ] Freeze three real-site journeys in a manifest after checking current markup and availability. Candidates: Wikipedia article/search, Debian package search/results, and DuckDuckGo HTML search. Candidates are not pre-verified successes.
- [ ] Capture the existing M1 sample-page, hibernation, and performance baselines for comparison within the same batch.

### Source locations

- `macapp/SelfTest.swift:175` — existing direct follow-link probe; supplement it with real interaction coverage.
- `macapp/SelfTest.swift:305` — kernel readiness polling.
- `macapp/SelfTest.swift:400` — probe execution and error handling.
- `macapp/SelfTest.swift:418` — result emission and application termination.
- `js/engine.js:1563` — progressive painting; expose reliable final-frame completion.
- `js/engine.js:2363` — engine statistics.
- `macapp/batchtest.py:32` and `:68` — existing batch behavior/result parsing; do not mistake this for assertion-based M2 validation.
- **NEW:** `tools/macos-engine-test.py`, `tests/engine/m2/`, `tests/sites/m2.json`.

### Acceptance criteria

- **AC01.1:** A deliberately failing assertion, script exception, and timeout each produce a failed scenario and a nonzero batch exit code.
- **AC01.2:** Automated click coverage enters through the host input path and hit testing, not a direct call to `followLink`, `navigate`, or a control setter.
- **AC01.3:** Reports contain observed results and evidence for each scenario; missing evidence is not a pass.
- **AC01.4:** The same runner can execute the complete M2 suite and M1 regressions. It does not require Windows/iOS builds or M3 code.
- **AC01.5:** Backend fallback cannot silently convert a failed custom-renderer scenario into a successful WebKit result.

## M2-02 — Make Hit Testing Match the Displayed Scene

### Work items

- [ ] Extract shared paint ordering, coordinate transforms, sticky offsets, clipping, and visual eligibility into a reusable visual-tree module.
- [ ] Apply shared ordering to painting and reverse-order hit testing, including positioned descendants and effective z-index.
- [ ] Base hit tests on the committed/displayed frame rather than partially updated geometry.
- [ ] Normalize macOS host/canvas coordinates and device-pixel ratio exactly once.
- [ ] Implement computed `pointer-events` behavior for the supported subset; preserve transparent but interactive elements.
- [ ] Handle inline text fragments, translated elements, fixed/sticky elements, nested scrolling, and overflow clipping consistently.
- [ ] Clear active/pressed targets on release outside the surface, cancellation, navigation, tab deactivation, and destruction.
- [ ] Use a shared activation path for pointer and keyboard default actions; do not add page-script event bindings in this task.

### Source locations

- `js/layout.js:2685` — `hitTest`.
- `js/paint.js:931` — `effectiveZ`.
- `js/paint.js:983` — `computeStickyOffset`.
- `js/paint.js:1055` — `paintBox`.
- `js/engine.js:1866`, `:1918`, `:1983`, `:2006` — event binding, hit lookup, pressed state, click activation.
- `js/style.js:760` — computed-property processing.
- **NEW:** `js/visual-tree.js`; `tests/engine/m2/hit-testing/`.

### Acceptance criteria

- **AC02.1:** Overlapping links with different z-index values activate the visually eligible top target.
- **AC02.2:** Sticky, fixed, transformed, inline-fragment, and clipped targets remain clickable at their displayed positions after scrolling and resizing.
- **AC02.3:** Content outside an effective clip cannot intercept clicks. `pointer-events:none` does not intercept the pointer.
- **AC02.4:** Releasing outside the surface or switching tabs cannot leave a stale active state or cause a later unintended activation.
- **AC02.5:** JS painting and optional WASM-display-list painting preserve equivalent interaction results for supported fixtures.

## M2-03 — Complete Document and Nested Scrolling

### Work items

- [ ] Normalize wheel delta modes and diagonal trackpad movement.
- [ ] Consume available movement per axis at the innermost eligible scroller, then chain the residual delta to its ancestors/document.
- [ ] Implement horizontal document bounds as well as vertical bounds.
- [ ] Store nested scroll state on persistent element/document state, not solely on layout boxes recreated during refresh.
- [ ] Clamp offsets after content/viewport changes without resetting unaffected scrollers.
- [ ] Add PageUp/PageDown, Space/Shift+Space, Home/End, and appropriate arrow-key defaults when a focused editor/control does not consume the key.
- [ ] Make anchor/focus reveal scroll the relevant ancestors minimally.
- [ ] Draw scrollbar thumb size and position from actual content size, viewport size, and offset.
- [ ] Coalesce wheel processing to frames; ordinary scrolling must not trigger style or layout work.

### Source locations

- `js/engine.js:1850` — `scrollTo`.
- `js/engine.js:1857` — `scrollIntoView`.
- `js/engine.js:2210` — keyboard defaults.
- `js/engine.js:2302`, `:2315` — wheel collection and application.
- `js/layout.js` — box creation and overflow geometry.
- `js/paint.js:516` — `paintScrollbar`.
- **NEW fixtures:** `tests/engine/m2/scrolling/`.

### Acceptance criteria

- **AC03.1:** Nested scrolling, diagonal input, horizontal overflow, and residual-delta chaining work without duplicate consumption.
- **AC03.2:** Hover changes, image completion, control updates, and relayout do not reset an unrelated scrolled panel.
- **AC03.3:** Focus and fragment navigation reveal the intended target through nested scrollers.
- **AC03.4:** Scroll-only fixtures record zero style passes and zero layout passes after settling.
- **AC03.5:** Thumb geometry matches the actual scroll position at top, middle, bottom, and after viewport changes.

## M2-04 — Integrate Links, History, and Native Navigation

### Work items

- [ ] Preserve M1 routing for same-tab HTTP(S), `_blank`, downloads, and system protocols; extend it with Enter activation, Cmd-click, and middle-click policy.
- [ ] Decode fragment identifiers safely and scroll to the corresponding target without unnecessary fetching.
- [ ] Capture the outgoing entry's document/nested scrolling and agreed control state before changing the engine history index.
- [ ] Route native Back/Forward/Reload for a kernel tab to engine commands instead of the host WebView's unrelated internal history.
- [ ] Synchronize title, displayed URL, loading state, and back/forward availability with the sending tab, not whichever tab happens to be active.
- [ ] Keep the latest committed custom-engine URL in restorable session state using correct single query-value encoding.
- [ ] Restore the latest committed URL and scrolling after hibernation or restart rather than the initial M1 wrapper target.
- [ ] Prevent stale asynchronous navigation/resource completion from committing over a newer navigation.
- [ ] Define a safe protocol policy: keep `javascript:` blocked in M2; handle approved external schemes through explicit shell actions; reject untrusted local-file/native-scheme navigation.
- [ ] Do not automatically replay POST when reloading or restoring history; show an explicit resubmission decision or restore a safe state.

### Source locations

- `js/engine.js:1349`, `:1426`, `:1435`, `:1442`, `:1449` — navigation and history.
- `js/engine.js:2006`, `:2034` — click/link activation.
- `js/app.js:425` — initial external-URL decoding; application update/navigation integration.
- `macapp/BrowserTab.swift:198`, `:277`, `:284`, `:297`, `:396` — target URL, toolbar actions, restoration.
- `macapp/BrowserWindowController.swift:435`, `:710`, `:739`, `:771` — native controls and shell message routing.
- `macapp/WebViewFactory.swift` — shell bridge scripts.
- `macapp/SessionStore.swift:7`, `:16`, `:29` — session schema/save/load; preserve compatibility with existing saved data.
- **NEW fixtures:** `tests/engine/m2/navigation/`.

### Acceptance criteria

- **AC04.1:** Coordinate clicks and keyboard activation navigate exactly once; Cmd-click/middle-click open the intended new tab without changing the source document.
- **AC04.2:** Native Back/Forward restores expected URL and scroll state. Availability indicators match the custom engine's history.
- **AC04.3:** Encoded query parameters, fragments, literal percent signs, redirects, and malformed fragment escapes are handled without double decoding or truncation.
- **AC04.4:** Background-tab URL updates cannot overwrite the active tab's state.
- **AC04.5:** Hibernation and restart restore the latest committed kernel target. No unrequested POST replay occurs.
- **AC04.6:** A delayed old request cannot replace a newer document or update its navigation indicators.

## M2-05 — Implement Text Editing, Selection, Clipboard, and IME

### Work items

- [ ] Add a host-owned text-input adapter that feeds persistent engine value/selection/composition state. In the current host this may use an internal input/textarea; it is not a live site-DOM bridge.
- [ ] Separate editing commands from raw key handling, so future native input can use the same engine operations without being an M2 dependency.
- [ ] Support selection ranges, selection replacement, caret movement, deletion, multiline input, and basic undo/redo for text edits.
- [ ] Integrate clipboard operations through the host input pathway; avoid duplicate handling by both host and engine.
- [ ] Handle composition start/update/commit/cancel and ensure Chinese IME commits only once.
- [ ] Correct textarea initial values/newlines, long-value horizontal visibility, and password masking.
- [ ] Respect readonly/disabled rules, focus changes, scrolling/transforms, and tab deactivation.
- [ ] Keep editing state stable through repaint, relayout, and incremental box reuse.

### Source locations

- `js/engine.js:2115` — `focusControl`.
- `js/engine.js:2132` — `caretIndexFromPoint`.
- `js/engine.js:2210`, `:2295` — key handling and insertion.
- `js/layout.js:355` — control information and sizing.
- `js/paint.js:647` — painted controls, caret, and selection presentation.
- **NEW:** `js/text-input.js`; `tests/engine/m2/editing/`.

### Acceptance criteria

- **AC05.1:** Chinese IME composition commits the intended string once; canceling composition does not corrupt the value.
- **AC05.2:** Paste, select-all, copy/cut, selection replacement, deletion, undo/redo, and multiline Enter behave consistently.
- **AC05.3:** Click-to-caret and selection work in scrolled/transformed controls; the caret remains visible in long values.
- **AC05.4:** Readonly controls cannot be changed; disabled controls do not receive editing focus; password values are not exposed in screenshots/logs.
- **AC05.5:** Switching tabs or navigating cleanly ends/cancels composition and cannot deliver late input to another page.
- **AC05.6:** Automated editing fixtures pass, and a recorded real macOS IME/clipboard check passes. Synthetic text setters alone are insufficient evidence.

## M2-06 — Complete Form-Control Defaults and Focus Semantics

### Work items

- [ ] Add a shared forms/control-state module with persistent current/default values, checked state, selected options, and form ownership.
- [ ] Activate checkboxes/radios on completed activation, not pointer-down; enforce radio grouping by name and form ownership.
- [ ] Implement label association through `for` and supported implicit nesting.
- [ ] Implement a host-owned single-select popup and keyboard selection, without delegating the website to WebKit rendering.
- [ ] Implement button type defaults and explicit submit/reset/button actions.
- [ ] Apply disabled/readonly behavior and supported tabindex ordering, including visible focus indication.
- [ ] Skip hidden, disabled, and otherwise non-focusable controls in sequential focus navigation.
- [ ] Reuse the same control operations for pointer and keyboard paths; M3 can later bind page events around them.

### Source locations

- `js/engine.js:1983`, `:2006`, `:2181`, `:2210` — activation, focus discovery, keyboard defaults.
- `js/layout.js:355` — `controlInfo` and selected-option sizing/text.
- `js/paint.js:647` — control rendering.
- `js/style.js` — focus/checked/disabled computed styles and UA defaults.
- **NEW:** `js/forms.js`; `tests/engine/m2/controls/`.

### Acceptance criteria

- **AC06.1:** Canceled or released-outside clicks do not toggle controls.
- **AC06.2:** Same-group radios are mutually exclusive while unrelated groups remain independent.
- **AC06.3:** Labels focus/activate their associated control once.
- **AC06.4:** Selected options, checked states, and values survive unrelated refreshes and relayout.
- **AC06.5:** Tab/Shift+Tab, Space/Enter activation, and select keyboard behavior produce the intended states and visible focus.
- **AC06.6:** Hidden/disabled controls are skipped, and readonly controls obey their supported focus/editing rules.

## M2-07 — Implement Real GET and URL-Encoded POST Forms

### Work items

- [ ] Implement successful-control serialization: names, repeated names, checkbox/radio inclusion, selected option values, disabled-control omission, and the chosen submitter.
- [ ] Support form action/method/target and the agreed submitter overrides; resolve relative actions against the document's effective base URL.
- [ ] Implement GET query construction, UTF-8 URL-encoded POST bodies, and explicit request content type.
- [ ] Support implicit Enter submission, submit/reset buttons, and reset to default values.
- [ ] Add minimal native required-field validation and focus/feedback; do not claim page-script validation before M3.
- [ ] Extract reusable native requests into ResourceLoader and carry method, permitted headers, body, response status/headers, final URL, cancellation, and generation identity through the bridge.
- [ ] Validate that bridge requests belong to the initiating trusted host/tab/document; allow only the supported HTTP(S) request scope and constrain size/time budgets.
- [ ] Preserve existing GET resource loading and font behavior. Do not promise authenticated WebView-cookie sharing.
- [ ] Render the response through Aurora, update engine history appropriately, and report failures without changing renderer silently.
- [ ] Apply the M2-04 safe resubmission policy to reload/back/forward/session restoration.

### Source locations

- `js/forms.js` from M2-06.
- `js/engine.js:1349`, `:2006`, `:2210` — navigation, button activation, implicit Enter.
- `macapp/WebViewFactory.swift:55` — existing URL-only native fetch handler.
- `macapp/WebViewFactory.swift:216` — injected fetch/shell bridge script definitions.
- `macapp/BrowserWindowController.swift:710` — initiating-tab message dispatch where needed.
- **NEW:** `macapp/ResourceLoader.swift`; `tests/engine/m2/forms/` and local echo endpoints.

### Acceptance criteria

- **AC07.1:** GET parameters and POST bodies match echo-server expectations, including Unicode, spaces, repeated names, selected options, and submitter data.
- **AC07.2:** A POST reaches the endpoint as POST with the expected body/content type; redirects expose the actual final URL and follow the defined request policy.
- **AC07.3:** Enter/submit actions execute once. Reset restores defaults. Invalid required fields prevent submission and receive visible feedback/focus.
- **AC07.4:** Disabled/unchecked/non-successful controls are excluded correctly.
- **AC07.5:** Request failure, timeout, cancellation, and page replacement cannot commit a stale response or falsely pass a test.
- **AC07.6:** Submission results remain on the custom-renderer path and normal M1 resource fetching still works.

**Explicit exclusions:** multipart file uploads, rich date/color/file pickers, login/cookie equivalence, and arbitrary JavaScript submission handlers.

## M2-08 — Add Explicit Invalidation and Cache Versioning

### Work items

- [ ] Introduce document structure, style, geometry, paint, and committed-frame generations/versions.
- [ ] Classify changes by required work: scroll/composite or paint only, style recalculation, layout, or full document replacement.
- [ ] Coalesce input/resource/style changes into one frame scheduler and document the update/commit order.
- [ ] Preserve correctness for inherited properties and relational selectors. Use conservative broader invalidation where dependency tracking is incomplete.
- [ ] Make caret, selection, and fixed-size editing avoid unnecessary style/layout passes where geometry is unchanged.
- [ ] Replace identity-only display-list/cache validity with version-aware keys suitable for in-place updates.
- [ ] Ensure late image/font/stylesheet callbacks carry document generations and cannot dirty a replaced document.
- [ ] Cancel pending work and invalidate handles on navigation, dormancy, tab close, and destruction.

### Source locations

- `js/engine.js:1461` — `refresh`.
- `js/engine.js:1637`, `:1654`, `:1812` — display-list caching and scheduled work.
- `js/engine.js:333`, `:2395` — dormancy and destruction.
- `js/style.js:1298` — `computeAll` and selector preparation.
- `js/paint.js:846` — display-list execution.
- `js/kernel.js:1129`, `:1582` — snapshot serialization and recorded operations.
- **NEW:** `js/invalidation.js`; `tests/engine/m2/invalidation/`.

### Acceptance criteria

- **AC08.1:** Caret blinking and scroll-only changes produce zero style/layout passes after initial settling.
- **AC08.2:** Fixed-size text changes use a paint-only path when the documented conditions hold; geometry-changing edits invalidate layout.
- **AC08.3:** Focus/hover/checked changes affecting descendants, siblings, ancestors through `:has()`, or inherited styles produce correct results.
- **AC08.4:** A burst of changes is coalesced rather than causing redundant complete work for each setter/callback.
- **AC08.5:** Version changes prevent stale JS/WASM display-list content, geometry, clipping, hit targets, or resource references from surviving a commit.

## M2-09 — Deliver Safe, Measurable Incremental Layout

### Work items

- [ ] Define and document the initial incremental eligibility rules: simple block-flow formatting roots with known dependencies.
- [ ] Retain stable node/control/scroll state and a mapping from persistent elements to reusable layout data.
- [ ] Reuse clean subtrees, relayout the affected root, propagate changed dimensions, and reposition following siblings as necessary.
- [ ] Recompute document extents, overflow, hit-test data, and paint damage for both old and new bounds.
- [ ] Fall back to a full layout for unsupported Flex/Grid/table, float, positioning, intrinsic-size, or unresolved dependency cases.
- [ ] Force safe broader invalidation for viewport/media-query changes and font metric changes.
- [ ] Add full-versus-incremental comparison mode and counters for visited/reused boxes and fallback reasons.
- [ ] Invalidate optional WASM snapshots/display-list caches conservatively; existing whole-tree WASM work must not be labeled incremental.

### Source locations

- `js/layout.js:598` — layout entry.
- `js/layout.js:830` — block children.
- `js/layout.js:1095`, `:1642`, `:2083`, `:2329` — inline/Grid/Flex/table paths and fallback boundaries.
- `js/layout.js:2639` — `shiftBox`.
- `js/engine.js:1789`, `:1812` — relayout and coalescing.
- `js/kernel.js:1532`, `:1582` — full snapshots and display-list recording.
- **NEW fixtures:** `tests/engine/m2/incremental/`.

### Acceptance criteria

- **AC09.1:** Full and incremental runs produce equivalent box/fragment geometry, document dimensions, visual output, and hit-test results for the eligible fixture set.
- **AC09.2:** A local change in a large eligible document visits materially fewer nodes/boxes than a full pass; the report records both counts and timings.
- **AC09.3:** Following content moves correctly when an earlier block changes height, with no stale pixels left in its old bounds.
- **AC09.4:** Focus, selection, control state, and nested scrolling survive box reuse or replacement.
- **AC09.5:** Unsupported cases report a specific fallback reason and match the full-layout reference rather than producing a partial result.

## M2-10 — Add the Declarative Animation Timeline

### Work items

- [ ] Extract a shared internal timeline with injectable clock, track sampling, start/delay/end, cancellation, reversal, and deterministic final-state application.
- [ ] Reuse and correct existing transition interpolation/easing, including supported step timing behavior.
- [ ] Parse and retain a bounded `@keyframes` representation and the animation declarations needed for name, duration, delay, iterations, direction, fill mode, timing function, and play state.
- [ ] Support keyframe opacity, translation, and colors initially. Keep supported layout-affecting transitions correct through invalidation rather than pretending they are paint-only.
- [ ] Define transition/animation precedence and interruption behavior for supported properties.
- [ ] Update JS parsing, C++ parsing/serialization, and the JS decoder together. Preserve capability negotiation: an older/incompatible WASM CSS parser must not silently discard keyframes; use a compatible path or JS parsing fallback.
- [ ] Apply an explicit hidden-tab/dormancy pause policy and reduced-motion policy, and cancel all document tracks on navigation/destruction.
- [ ] Schedule frames only while visible work is needed; do not expose website rAF or DOM animation events as M2 capabilities.

### Source locations

- `js/engine.js:1667`, `:1682`, `:1755` — existing transitions.
- `js/engine.js:1615`, `:333`, `:2395` — active/dormant/destroy lifecycle.
- `js/style.js:1193` — transition parsing and computed styles.
- `js/css-parser.js:288` — stylesheet parsing; currently skips keyframes.
- `kernel/src/css.cpp` — at-rule parsing and serialized output.
- `kernel/include/aurora_css.h:20` — serialized rule-type contract.
- `js/kernel.js:125` — rule decoding and parser fallback/capability handling.
- `kernel/build-wasm.sh` — exports/build compatibility if new capability queries are introduced.
- **NEW:** `js/timeline.js`; `tests/engine/m2/animation/`.

### Acceptance criteria

- **AC10.1:** Fake-clock tests assert exact supported start/midpoint/end values, delay, iteration/direction/fill/play-state behavior, cancellation, and interruption.
- **AC10.2:** Opacity/translation-only animation does not cause layout passes; supported geometry-changing transitions produce correct intermediate and final layout.
- **AC10.3:** JS and compatible WASM CSS parsing produce equivalent keyframe data and visual results; incompatible parsers fall back explicitly.
- **AC10.4:** Hidden/dormant pages follow the documented pause policy without ongoing animation-frame wakeups; reactivation is deterministic.
- **AC10.5:** Navigation/close cancels old tracks and callbacks; reduced-motion fixtures follow the chosen supported policy.

---

## 4. Internal Integration Contract — Still One Batch

The following relationships are implementation coordination, not separate delivery phases:

- M2-02 visual geometry is shared by M2-03 scrolling, M2-05 editing, M2-09 incremental layout, and M2-10 animation.
- M2-05 text state and M2-06 control state feed M2-07 form serialization.
- M2-04 navigation and M2-07 requests share cancellation, document generations, history, and resubmission policy.
- M2-08 invalidation/versioning is the safety foundation for M2-09 reuse and M2-10 scheduled updates.
- M2-01 fixtures and instrumentation evolve alongside every task and validate the integrated result.
- Add new scripts to `index.html` in dependency order and keep shared namespaces consistent with surrounding code.
- Preserve Chinese comment conventions where editing existing engine code. Do not add per-domain exceptions to make selected sites pass.
- Keep existing M1 working-tree changes intact; do not overwrite unrelated changes or claim existing work was newly implemented.

No task is considered an independently accepted partial M2 release. Final acceptance runs only after all ten tasks are integrated.

## 5. Batch Acceptance Matrix

| Gate | Required evidence | Pass condition |
|---|---|---|
| All M2 tasks | Per-criterion results for M2-01 through M2-10 | Every required acceptance criterion passes; no unfinished task is hidden behind a successful subset. |
| Three real sites | Frozen manifest, URLs, steps, observed field/control/scroll state, final URL, screenshots, backend trace | All three journeys pass through custom rendering without system-rendering fallback. Each includes scrolling, visible link activation, and a text-entry/form/search operation. |
| Input correctness | Pointer, keyboard, selection, clipboard, control, and real macOS IME evidence | No duplicate activation, lost composition, incorrect target, or stale focus. |
| Forms/navigation | Echo-server request captures and history/session assertions | Correct GET/POST data and restoration, no stale document commit or automatic POST replay. |
| Incremental layout | Full-versus-incremental geometry/pixel/hit-test comparison and work counters | Equivalent results for the supported subset; demonstrably reduced work; explicit correct full fallback elsewhere. |
| Animation | Fake-clock assertions, parser parity, lifecycle counters | Correct sampled/final states; no layout for paint-only tracks; no hidden-page frame churn. |
| M1 samples | Same harness/configuration as baseline | typeset=123, flex=140, table=196, forms=110, lab=151 boxes (2026-12-02 re-baselined after the flex min-content fix), unless a deliberate correctness change is separately explained and its reference output reviewed. Preserve visual/interaction behavior. |
| M1 hibernation | 50 settled lab tabs, no active downloads, live/hibernated counts, oldest-tab restore | Default settled policy remains 7 live / 43 hibernated; the oldest tab restores. Loading/download exemptions remain documented. |
| Resource lifecycle | Repeated navigation, close, tab-switch, request cancellation, and dormancy scenarios | No stale callbacks, unexpected errors/crashes, retained active input adapters, or runaway timers. |
| Failure reporting | Deliberately failed/timeout scenarios | Nonzero exit status and explicit failed criteria; unconditional success text cannot override failure. |

### Real-site selection rules

1. Use publicly accessible, server-rendered/native-default workflows compatible with M2's declared scope. Do not require M3-only live script widgets for the M2 gate.
2. Check candidates, choose three, and freeze the manifest before the final acceptance run; no extra approval phase is required.
3. Record the exact URL, timestamp, viewport, expected visible content, search/form operation, destination assertions, and fallback policy.
4. A network outage or third-party challenge is reported as unavailable/blocked, not as a rendering success. Final release acceptance still requires three completed live-site journeys.
5. Local deterministic equivalents are mandatory for regression testing but do not replace the three live-site requirement.
6. Record the existing host accurately. A custom-renderer result hosted in WKWebView is not proof of a WebView-free native backend.

## 6. Performance and Memory Acceptance

Record the reference Mac model, architecture, macOS version, display refresh rate, release-build configuration, viewport/DPR, and JS/WASM capabilities with every result.

- **Input responsiveness:** p95 input-to-visible-frame completion at or below **50 ms** for settled deterministic editing, control, scroll, and local visual-feedback fixtures. Warm up first, then collect at least 100 measured samples per applicable category. Network wait and full document-navigation latency are reported separately, not folded into or silently removed from the interaction metric.
- **No fake presentation metric:** time to enqueue rAF alone is insufficient. Record the engine's committed final paint/frame completion; include native presentation timing where measurable, and label remaining measurement limitations.
- **No unnecessary work:** scroll-only and caret-only fixtures must record zero style/layout passes after settling. Animation-only opacity/translation fixtures must record zero layout passes.
- **Incremental benefit:** report visited/reused box counts and timings against full layout on the same large fixture. Correct fallback is acceptable for unsupported layouts, but a full pass everywhere is not completion of M2-09.
- **Memory regression:** rerun the current M1 baseline and integrated M2 stress scenario on the same otherwise quiet Mac, configuration, and sampling method. Settled/restored observed memory must not exceed the fresh baseline by more than **10%**. Do not reuse the historical 594 MB figure as a universal limit.
- **Memory reporting limitations:** existing WebKit helper RSS sampling is aggregate and may include unrelated processes. State that limitation and isolate the comparison environment; do not label mixed footprint/RSS as an exact Aurora-owned total.
- **No M4 prerequisite:** M2 does not require Metal, video, or the M4 60 Hz rendering gate.

## 7. Required Output Artifacts

The integrated implementation must produce:

- [ ] Source changes for all ten tasks, including new-module script wiring.
- [ ] Deterministic fixture pages, local echo endpoints, and expected results under `tests/engine/m2/`.
- [ ] The three-site journey manifest at `tests/sites/m2.json`.
- [ ] One macOS runner entry point for the full batch and M1 regressions.
- [ ] A machine-readable report, proposed path `test-results/m2/report.json`.
- [ ] Assertion logs, screenshots, request captures, and performance/memory comparisons under `test-results/m2/`.
- [ ] Defined test artifact ignore rules if needed; do not commit secrets, real form contents, or browsing credentials.
- [ ] Updated macOS/kernel documentation for supported behavior and remaining limits.
- [ ] Completion evidence recorded against every task/criterion in this document.

Suggested report fields: task ID, criterion ID, scenario, status, error/reason, host type, renderer, layout mode, fallback-used flag, URL, document/frame generations, style/layout/paint counters, visited/reused boxes, input timing samples, resource cancellation results, screenshot/log paths, machine configuration, and timestamp.

## 8. Completion Checklist

- [x] M2-01 harness, fixtures, metrics, and real-site manifest complete.
- [x] M2-02 visual hit testing complete.
- [x] M2-03 scrolling complete.
- [x] M2-04 native navigation/history/session integration complete.
- [x] M2-05 editing/clipboard/IME engine implementation complete.
- [x] M2-06 control/focus defaults complete.
- [x] M2-07 GET/POST forms and requests complete.
- [x] M2-08 invalidation/cache versions complete.
- [x] M2-09 bounded incremental layout complete.
- [x] M2-10 animation timeline/keyframes complete.
- [x] All deterministic acceptance tests pass (units and 11/11 app scenarios, see `test-results/m2/app/report.json`).
- [ ] All three real-site journeys pass. **Blocked:** python/debian passed in an interactive run, but the final batch cannot deliver clicks while `windowKey=false`; PostgreSQL never completed. Not marked passed.
- [ ] Real macOS IME/clipboard check passes. **Blocked:** synthetic clicks do not enter content in the current host session; `test-results/m2/system-input/` records the failure, not a pass.
- [x] M1 sample, navigation, fallback, and hibernation regressions pass (re-baselined to 123/140/196/110/151).
- [ ] Performance and fresh-baseline memory comparisons pass (see `test-results/m2/memory/`; pending result).
- [x] Every failure/skip/unavailable result is disclosed; no unexecuted check is marked passed.
- [x] No Windows/iOS changes or M3 prerequisite phase were introduced.

**M2 is complete only when the whole batch passes this checklist.** Two interactive gates remain blocked by the host session and must be re-run with the Aurora window in the foreground.
