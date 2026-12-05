---
title: 测试与自检
description: 静态检查、Node 单测、Windows 单测、Puppeteer 回归、macOS 真机自检与 M5 指标。
---

# 测试与自检

Aurora 的验证分三层：静态检查、单元/回归测试、真机自检。CI 覆盖了其中大部分静态与构建步骤；WPT、站点矩阵与 M5 内存测试需要在 macOS 上手动运行。

## 快速静态检查

提交前至少跑这一组：

```bash
node --check js/*.js
for file in tools/*.mjs; do node --check "$file"; done

node tools/version.mjs --check
node tools/check-iss.mjs

node --test tools/update.test.mjs tools/version.test.mjs tools/passwords.test.mjs
```

| 命令 | 检查内容 |
| --- | --- |
| `node --check` | JavaScript 语法 |
| `tools/version.mjs --check` | 各平台版本是否与 changelog 一致 |
| `tools/check-iss.mjs` | Inno Setup 脚本与简体中文语言文件 |
| `node --test ...` | 更新检查、版本同步、密码库加密/锁定/持久化 |

## Windows 单元测试

```powershell
dotnet test winapp.tests/Aurora.Windows.Tests.csproj -c Release
```

覆盖窗口初始尺寸、旧会话、非法/离屏边界、多显示器放置与收缩，不覆盖浏览器整体。

## Web 外壳回归

`tools/web-test.mjs` 使用 `puppeteer-core` 对起始页、快捷方式、favicon、书签、渐进绘制、隐藏标签、自适应画质、滚动与天气/定位回退做检查。

```bash
# 先启动静态服务器
pnpm dlx serve -l 8099 .

# 再运行（需要本机 Chromium）
CHROMIUM=/path/to/chrome node tools/web-test.mjs
```

注意：

- 脚本默认读取 `http://127.0.0.1:8099/index.html`。
- 输出目录写死在脚本顶部（`/data/workspace/...`），在普通开发机上需要改成可写路径。
- 它不属于当前安装包 CI 的必跑步骤。

## 基准测试

```bash
AURORA_BASE_URL=http://127.0.0.1:8099 \
CHROMIUM=/path/to/chrome \
AURORA_BENCH_OUT=test-results/bench \
node tools/bench.mjs
```

`tools/bench.mjs` 会记录引擎耗时、滚动帧、长任务与可选堆数据，输出到 `AURORA_BENCH_OUT`。不设置时使用固定的容器路径。

## macOS 真机自检

自检通过环境变量驱动，直接运行应用二进制：

```bash
AURORA_SELFTEST=1 \
AURORA_SELFTEST_URL=https://example.com \
AURORA_SELFTEST_SELF_ENGINE=1 \
AURORA_SELFTEST_WAIT=30 \
./dist/Aurora.app/Contents/MacOS/Aurora
```

| 变量 | 默认 | 作用 |
| --- | --- | --- |
| `AURORA_SELFTEST=1` | 关闭 | 启用自检流程 |
| `AURORA_SELFTEST_URL` | 内置内核页 | 目标地址 |
| `AURORA_SELFTEST_SELF_ENGINE=1` | 关闭 | 把 `http(s)` 目标包装为 `aurora://kernel?url=...` |
| `AURORA_SELFTEST_WAIT` | `25` 秒 | 等待上限，范围 1–300 |
| `AURORA_SELFTEST_POLL_MS` | `1000` 毫秒 | 内核就绪轮询间隔，最小 250 毫秒 |
| `AURORA_PROBE` | 无 | 注入的统计脚本路径；M2 探针必需 |
| `AURORA_SNAPSHOT` | 无 | 截图输出路径 |
| `AURORA_MEMORY_STRESS` | 关闭 | 创建指定数量的标签做压力测试 |
| `AURORA_MEMORY_URL` | `aurora://kernel?page=lab` | 压力测试页面 |
| `AURORA_DISABLE_WASM=1` | 关闭 | 仅在自检模式下由外壳注入，强制纯 JS 回退用于基线对比 |
| `AURORA_QUICKJS_SMOKE=1` | 关闭 | QuickJS 宿主冒烟检查 |
| `AURORA_PAGE_SCRIPT_SELFTEST=1` | 关闭 | 页面脚本宿主自检 |
| `AURORA_SELFTEST_ACTION` | 无 | 额外动作，例如 `openSelfEngine` |
| `AURORA_DEBUG=1` | 关闭 | 输出导航与桥接调试日志 |

探针示例：

```js
(function () {
  var e = AuroraApp.engine, s = e.getStats();
  return 'load=' + s.load + ' firstPaint=' + s.firstPaint +
    ' style=' + s.style + ' layout=' + s.layout + ' paint=' + s.paint;
})()
```

50 标签内存压力测试：

```bash
AURORA_SELFTEST=1 \
AURORA_MEMORY_STRESS=50 \
AURORA_SELFTEST_WAIT=8 \
./dist/Aurora.app/Contents/MacOS/Aurora
```

需要基线对比时关闭休眠：

```bash
AURORA_HIBERNATION=0 \
AURORA_SELFTEST=1 \
AURORA_MEMORY_STRESS=50 \
./dist/Aurora.app/Contents/MacOS/Aurora
```

## WPT、站点矩阵与 M5

这些工具需要 macOS 应用与 Python 3：

```bash
# WPT 静态 reftest 子集
python3 tools/wpt-run.py --app dist/Aurora.app \
  --manifest tests/wpt/manifest.json \
  --manifest tests/wpt/manifest.wpt.json \
  --out test-results/wpt --keep

# 站点矩阵：P0 20 个 + 全量 100 个
python3 tools/site-matrix.py --app dist/Aurora.app --tier both --out test-results/sites

# 崩溃恢复、熔断与标签级隔离
python3 tools/m5-mac-test.py --app dist/Aurora.app \
  --isolation shared,per-tab --out test-results/m5

# 50 标签内存基线
python3 tools/m5-memory.py --app dist/Aurora.app --tabs 50 --out test-results/memory

# 聚合为 M5-REPORT.md
node tools/m5-report.mjs
```

WPT 与站点矩阵支持 `--resume` 分批续跑；站点矩阵另支持 `--start`。

### 2026-12-04 的 M5 结果

| 指标 | 结果 |
| --- | --- |
| WPT 静态用例 | 43 / 63（68.25%，其中上游 48 例） |
| WPT P0 模块 | 37 / 57（64.91%，未达 70% 目标） |
| 站点矩阵 P0 | 18 / 20 |
| 站点矩阵全量 | 74 / 100 |
| 崩溃恢复与熔断 | shared / per-tab 各 10 / 10 |
| 50 标签内存峰值 | 536.7 MB（低于 653 MB 门槛） |

::: warning 口径说明
以上数据仅来自 macOS，使用固定演示页与固定用例集，不能代表所有真实网站，也不是正式性能或兼容性认证。完整报告见仓库根目录的 [`M5-REPORT.md`](https://github.com/ikkjz/aurora-kernel/blob/main/M5-REPORT.md)。
:::

## CI 覆盖范围

`.github/workflows/build-installers.yml` 在推送到 `main` 或手动触发时：

1. 检查 `js/*.js` 与 `tools/*.mjs` 语法。
2. 检查版本源一致。
3. 运行更新、版本与密码库 Node 测试。
4. 运行 Windows 窗口几何单测。
5. 构建 Windows 自包含发布与 Inno Setup 安装包。
6. 构建 macOS 应用与 DMG。
7. 构建 iOS 未签名 IPA。
8. 上传 Actions Artifacts。

它**不**运行 WPT、站点矩阵、M5 自检，也不做 macOS 公证。发布 Release 由 tag 触发，见[版本与发布](/develop/release)。

## 加测试时的建议

- 渲染修复优先加最小 HTML/CSS 夹具，说明修复前后的盒树或像素差异。
- 不要把某个站点的 URL 写进内核逻辑；用 WPT 夹具或站点矩阵复现。
- 性能相关改动同时记录 `getStats()` 的样式、布局、绘制耗时与节点/盒数量。
- 涉及版本、安装器或密码库时，先跑对应的 Node 单测。

## 下一步

- [版本与发布](/develop/release)
- [参与共建](/develop/contributing)