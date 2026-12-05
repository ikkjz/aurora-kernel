---
title: 版本与发布
description: changelog 作为唯一版本源、tag 触发的多平台构建与 GitHub Release 发布流程。
---

# 版本与发布

Aurora 使用 **tag 驱动**的发布流程：版本号与 Release 正文只来自 `changelog/changelog.md`，推送版本 tag 后由 GitHub Actions 构建三端产物并创建 Release。

## 版本真源

`changelog/changelog.md` 的首节是唯一版本源：

```markdown
## [1.4.0-pre] - 2026-12-04
```

- 方括号内是版本号，`-` 后是日期。
- 首节同时作为 GitHub Release 正文。
- `tools/changelog.mjs version` 读取版本号；`tools/changelog.mjs notes` 读取首节正文。
- 不要在 `js/version.js`、csproj 或 Info.plist 中手改版本号，使用 `tools/version.mjs --write` 同步。

## 版本号规则

| 形式 | 含义 | Release 类型 |
| --- | --- | --- |
| `1.4.0` | 正式版本 | 正式发布 |
| `1.4.0-pre` | 预发布 | 自动加 `--prerelease` |
| `1.4.0-beta.2` | 带序号的预发布 | 自动加 `--prerelease` |

tag 可以是 `v1.4.0` 或 `1.4.0`，workflow 会去掉前缀后与 changelog 比对。**tag 版本必须与 changelog 首节完全一致**，否则发布 job 直接失败。

## 发布步骤

1. 修改 `changelog/changelog.md` 首节，写清版本号、日期与变更。
2. 同步各平台版本：

   ```bash
   node tools/version.mjs --write
   node tools/version.mjs --check
   ```

3. 跑静态检查与相关测试（至少 `node --check`、版本检查、安装器检查与 Node 单测）。
4. 提交改动。
5. 打 tag 并推送：

   ```bash
   git tag v1.4.0
   git push origin v1.4.0
   ```

6. 打开 Actions，等待 **Build and Release** 完成。
7. 检查 Release 资产与正文，确认预发布标记正确。

## Workflow 结构

`.github/workflows/release.yml` 由 tag 触发，调用 `build-installers.yml` 作为可复用 workflow：

| Job | 内容 |
| --- | --- |
| Windows | JS 语法、版本检查、Node 单测、.NET 单测、`win-x64` 自包含发布、WebView2 引导程序、Inno Setup 安装包 |
| macOS | `macapp/build.sh`、`hdiutil` 生成 DMG |
| iOS | `iosapp/build.sh` 生成未签名 IPA |
| Publish | 下载三个 artifact，校验文件存在，用 changelog 正文创建 GitHub Release |

发布的资产名固定为：

```text
Aurora-Setup-<version>-x64.exe
Aurora-macos.dmg
Aurora-iOS-unsigned.ipa
```

`publish` 会检查同名 Release 是否已存在；存在时跳过发布，不会覆盖或追加资产。**要更新已发布版本的资产，必须发一个新 tag。**

## main 分支构建

`build-installers.yml` 在推送到 `main` 时也会运行，但只上传 Actions Artifacts，不创建 Release。因此：

- main 上的修复不会自动进入已有 Release。
- 修好安装包问题后，需要打新的 tag 才会重新发布。
- 日常验证可以下载 Actions Artifacts，而不是等 Release。

## 发布前检查清单

- [ ] changelog 首节版本号、日期、正文已更新。
- [ ] `node tools/version.mjs --write` 已同步 `js/version.js`、csproj、两个 Info.plist、`installer/Aurora.iss`。
- [ ] `node --check`、Node 单测与 `node tools/check-iss.mjs` 通过。
- [ ] 涉及 Windows 的改动已确认 WebView2 检测与安装器脚本。
- [ ] 涉及 iOS 的改动确认 CI 仍能产出 IPA（未签名，发布说明中写清）。
- [ ] tag 与 changelog 版本一致。
- [ ] Release 说明包含已知限制，尤其是 WebView2 与未签名 IPA。

## 文档站部署

文档站使用独立的 `.github/workflows/docs.yml`：

- 推送到 `main` 且改动 `docs/**`、`changelog/changelog.md` 或 workflow 文件时触发。
- 使用 pnpm 安装、`pnpm build` 构建，上传 `docs/.vitepress/dist` 到 GitHub Pages。
- 首次使用前，在仓库 **Settings → Pages → Source** 选择 **GitHub Actions**。
- `DOCS_BASE` 默认是 `/aurora-kernel/`，适用于项目页；自定义域名或用户页需要改为 `/`。

文档站构建与应用发布互相独立：文档更新不需要打 tag，发布应用也不要求文档已部署。

## 常见发布问题

**tag 推送后 publish 失败，提示版本不匹配。** 检查 tag 去掉 `v` 后是否与 changelog 首节完全一致。

**Release 已存在，资产没有更新。** 这是预期行为。发布新 tag，或先删除旧 Release/tag 后重新推送（谨慎操作）。

**Windows 用户仍被提示安装 WebView2。** 先确认使用的是新 Release，而不是旧 tag 的资产；main 的修复不会回写旧 Release。

**macOS 首次启动被拦截。** 这是未公证的 ad-hoc 签名导致，安装说明中应保留右键打开或“隐私与安全性”放行步骤。

**iOS 无法直接安装。** 资产是未签名 IPA，发布说明必须明确需要重签。