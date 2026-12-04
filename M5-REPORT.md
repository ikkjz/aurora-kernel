# M5 验收报告（兼容与质量收口）

生成时间：2026/12/4 22:09:39

> 范围：仅 macOS。M1–M4 的渲染能力不在本报告评估范围。所有数字来自 `test-results/**/report.json`。

本轮先关闭了 B-01：自检 250ms 高频轮询与沙箱 iframe 导航形成活锁。生产修复为 1000ms 默认轮询、`_loading` 就绪判断，并清理诊断开关；本地脚本页与 `example.com` 复测均恢复非零盒数。

## 1. 指标

| 指标 | 实测 | 门槛 | 结论 |
| --- | --- | --- | --- |
| WPT 子集通过率 | 68.3% | ≥60% | PASS |
| WPT P0 模块通过率 | 64.9% | ≥70%（flex/grid/table/position） | FAIL |
| WPT 用例数 | 63（上游 48 / 本地 15） | ≥60，其中上游 ≥40 | PASS |
| P0 站点渲染 | 18/20 | ≥16/20 | PASS |
| 全量站点渲染 | 74/100（不可达 0） | ≥70/100 | PASS |
| 隔离：其他标签可用性 | B 可渲染=true，盒数 151→151 | A 崩溃后 B 仍可渲染 | PASS |
| 崩溃恢复成功率 | 10/10 | ≥9/10 | PASS |
| 恢复中位耗时 | 2420 ms | ≤5000 ms | PASS |
| 连续崩溃熔断 | giveUps=1 | ≥1 | PASS |
| 50 标签峰值内存 | 536.7 MB（有效口径=是） | ≤653 MB | PASS |

## 2. WPT 模块分布

| 模块 | 通过/总数 | 通过率 |
| --- | --- | --- |
| grid | 8/14 | 57.1% |
| position | 10/14 | 71.4% |
| flexbox | 5/12 | 41.7% |
| tables | 10/12 | 83.3% |
| flex | 3/4 | 75.0% |
| float | 2/2 | 100.0% |
| box | 2/2 | 100.0% |
| table | 1/1 | 100.0% |
| overflow | 1/1 | 100.0% |
| transform | 1/1 | 100.0% |

## 3. 隔离与恢复

| 模式 | 场景 | 结论 | 恢复 | 熔断 |
| --- | --- | --- | --- | --- |
| shared | all | PASS | 10/10 | 1 |
| per-tab | all | PASS | 10/10 | 1 |

崩溃为受控注入，走与真实 `webViewWebContentProcessDidTerminate` 相同的恢复入口；不等同于真实 OOM/SIGSEGV，也不构成进程级隔离的证明——真实进程终止未纳入本轮自动验证。恢复只还原 URL、滚动与重载，不保留 DOM、表单输入或脚本堆。

## 4. 失败明细

### WPT 失败用例
| 用例 | 模块 | 来源 | 状态 | 差异 | 说明 |
| --- | --- | --- | --- | --- | --- |
| flex-wrap | flex | local | fail | 0.0139 |  |
| grid-2x2 | grid | local | fail | 0.0139 |  |
| grid-gap | grid | local | fail | 0.01112 |  |
| css--css-flexbox--aspect-ratio-intrinsic-size-007 | flexbox | wpt | fail | 0.0391 |  |
| css--css-flexbox--aspect-ratio-intrinsic-size-012 | flexbox | wpt | fail | 0.1025 |  |
| css--css-flexbox--aspect-ratio-intrinsic-size-013 | flexbox | wpt | fail | 0.10852 |  |
| css--css-flexbox--aspect-ratio-nonreplaced-max-content-contribution-001 | flexbox | wpt | fail | 0.10636 |  |
| css--css-flexbox--auto-margins-001 | flexbox | wpt | fail | 0.01046 |  |
| css--css-flexbox--css-flexbox-row | flexbox | wpt | fail | 0.01063 |  |
| css--css-flexbox--css-flexbox-test1 | flexbox | wpt | fail | 0.01007 |  |
| css--css-grid--child-border-box-and-max-content-001 | grid | wpt | fail | 0.15473 |  |
| css--css-grid--child-border-box-and-max-content-002 | grid | wpt | fail | 0.08525 |  |
| css--css-grid--firefox-bug-1881495 | grid | wpt | fail | 0.10863 |  |
| css--css-grid--grid-flex-spanning-items-001 | grid | wpt | fail | 0.01901 |  |
| css--css-tables--baseline-vertical | tables | wpt | fail | 0.05219 |  |
| css--css-tables--border-conflict-resolution | tables | wpt | fail | 0.00845 |  |
| css--css-position--containing-block-change-button | position | wpt | fail | 0.01426 |  |
| css--css-position--containing-block-change-scrollframe | position | wpt | fail | 0.04344 |  |
| css--css-position--position-absolute-in-inline-005 | position | wpt | fail | 0.03099 |  |
| css--css-position--position-absolute-in-inline-006 | position | wpt | fail | 0.03099 |  |

### 站点失败分类
| 原因 | 数量 |
| --- | --- |
| zero-boxes | 26 |

失败站点：gitee(zero-boxes)、wikipedia(zero-boxes)、youtube.com(zero-boxes)、facebook.com(zero-boxes)、instagram.com(zero-boxes)、x.com(zero-boxes)、reddit.com(zero-boxes)、wikipedia.org(zero-boxes)、bbc.com(zero-boxes)、nytimes.com(zero-boxes)、theguardian.com(zero-boxes)、reuters.com(zero-boxes)、bloomberg.com(zero-boxes)、medium.com(zero-boxes)、quora.com(zero-boxes)、pinterest.com(zero-boxes)、twitch.tv(zero-boxes)、spotify.com(zero-boxes)、soundcloud.com(zero-boxes)、vimeo.com(zero-boxes)、dropbox.com(zero-boxes)、salesforce.com(zero-boxes)、wix.com(zero-boxes)、gitlab.com(zero-boxes)、etsy.com(zero-boxes)、gitee.com(zero-boxes)

## 5. 未验证项

- 真实 WebContent OOM/SIGSEGV（当前为受控注入）
- 真实系统 IME
- iOS / Windows

## 6. 结论

WPT 子集 43/63（68.3%），上游用例 48 个；P0 站点 18/20；全量站点 74/100（不可达 0）；崩溃恢复 10/10；50 标签峰值 536.7 MB。

WPT 用例只做 test/ref 像素比对，不代表 JS 行为、事件与动画的兼容性；站点成功率受本地网络可达性影响，不等同于内核兼容率。WPT P0 模块通过率未达门槛，相关差异属于 M1–M4 渲染能力，M5 未做站点特判或渲染语义修补。
