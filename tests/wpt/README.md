# WPT 子集

Aurora 只跑**静态 reftest**：一对页面分别用目标特性排版（`test`）与绝对定位色块（`ref`），
两侧都由自研内核渲染，再比较截图像素差。不涉及 JS testharness、事件与动画时序。

## 组成

| 文件 | 说明 |
| --- | --- |
| `manifest.json` | 本地夹具清单（由 `build_fixtures.py` 生成） |
| `fixtures/` | 15 对本地用例，覆盖 flex / grid / table / float / position / overflow / box |
| `manifest.wpt.json` | 上游清单（由 `tools/wpt-discover.mjs` 从 wpt.live 目录索引生成） |
| `cache/` | 备用：`tools/wpt-fetch.mjs` 下载的上游文件，默认不入库 |

## 运行

```bash
# 重新生成本地夹具
python3 tests/wpt/build_fixtures.py

# 发现上游用例（默认每模块 12 个）
node tools/wpt-discover.mjs --per-module 12

# 运行（可重复传 --manifest 合并清单）
python3 tools/wpt-run.py --app dist/Aurora.app \
  --manifest tests/wpt/manifest.json \
  --manifest tests/wpt/manifest.wpt.json \
  --out test-results/wpt --keep --timeout 45
```

`--keep` 会保留失败用例的 test/ref 截图到 `test-results/wpt/shots/`，便于人工判断差异性质。

## 判定

- 通过条件：`diff <= threshold`（默认 0.5%，比较时每通道容差 8）。
- `diff` = 不同像素数 / 视口像素数；两侧截图尺寸不同时裁剪到公共区域。
- `error` 表示自检未完成、截图缺失或零盒，**不计为通过**。
- 上游用例失败多为内核能力缺口（如 `display:grid` 未渲染、`flex-wrap` 未换行），
  也可能受 Ahem 字体与抗锯齿影响；报告只给统计与截图，不做人工豁免。

## 加用例

1. 在 `build_fixtures.py` 里加一对 test/ref，ref 必须用绝对定位给出唯一正确答案；
2. 或把文件放进 `fixtures/` 并手动加到 `manifest.json`。

不要为了让用例通过而修改 ref 去迁就内核实现——那会让子集失去意义。
