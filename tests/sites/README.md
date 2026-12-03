# 站点矩阵

逐站点启动一次 macOS app，用自研内核渲染首页，采集节点数、盒数、耗时与失败原因。
每个站点独立进程，避免内存与崩溃在站点之间累积。

## 清单

`matrix.json` 的 `p0` 是 20 个核心站点（国内可达优先），`full` 来自 `macapp/sites.txt` 的 100 个域名。
`expect` 可选，表示盒数下限；低于下限按失败计。

## 运行

```bash
# 先拿 P0 达标数据
python3 tools/site-matrix.py --app dist/Aurora.app --tier p0 --out test-results/sites

# 再跑全量覆盖面（可与其他任务并行，但会争 CPU/网络）
python3 tools/site-matrix.py --app dist/Aurora.app --tier full --out test-results/sites --timeout 30
```

`--tier both` 会在同一进程中先跑 P0 再跑全量，结果写入同一份 `report.json`。

## 分类口径

| 状态 | 含义 |
| --- | --- |
| `rendered` | 自检完成、盒数 > 0（且满足 `expect`） |
| `unreachable` | DNS / TLS / 离线 / 请求超时——**不计入内核失败** |
| `failed` | 可达但渲染失败：零盒、解析错误、快照失败、进程异常退出 |

覆盖率分母是 `attempted - unreachable`，报告同时给出 `coverageRate`（含不可达）与 `renderRate`（仅可达）。

## 限制

- 结果受本地网络、代理与站点反爬影响，不能等同于内核兼容率。
- 只渲染首页，不验证登录态、交互与多页导航。
- 单站点超时默认 50 秒；慢站点会被记为 `timeout`，可通过 `--timeout` 放宽。
