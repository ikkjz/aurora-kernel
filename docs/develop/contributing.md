---
title: 参与共建
description: 问题反馈、教程投稿、代码贡献与兼容性改进的协作约定。
---

# 参与共建

Aurora 是一个以学习和工程验证为目标的浏览器项目。欢迎提交问题、教程、兼容性样本、渲染修复与文档改进。

## 从哪里开始

- 先读[架构总览](/develop/architecture)，理解四层分工。
- 按[从源码构建](/develop/build)把应用跑起来。
- 按[测试与自检](/develop/testing)确认你的改动可以复现和验证。
- 路线图见 [Issue #1](https://github.com/ikkjz/aurora-kernel/issues/1)，新手任务见 [Issue #2](https://github.com/ikkjz/aurora-kernel/issues/2)。

## 提交问题

仓库使用结构化 Issue Forms，而不是空白 Issue：

- **问题反馈 / 功能建议**：问题类型、提交前确认、Aurora 版本、操作系统、系统版本/设备型号、具体问题、日志/截图。
- **教程投稿 / 使用技巧**：教程主题、教程类型、适用版本、适用系统、提交前确认、教程正文、截图/附件。

一个好的渲染问题至少包含：

1. 复现网址或最小 HTML/CSS 夹具。
2. Aurora 版本、操作系统与外壳版本。
3. 预期结果与实际结果。
4. 截图或录屏。
5. `AuroraApp.engine.getStats()` 输出（节点数、盒数、样式/布局/绘制耗时）。

```js
AuroraApp.engine.getStats()
```

::: tip 先确认版本
很多“安装包没生效”的问题，实际是下载了旧 Release。main 分支的 CI 只上传 Artifacts，不会自动更新已有 Release；请先核对版本号与 tag。
:::

## 提交代码

### 分支与提交

- 从 `main` 拉出功能分支，保持改动聚焦。
- 提交信息建议使用 Conventional Commits 前缀：`feat(scope):`、`fix(scope):`、`docs:`、`test:`、`chore:`。
- 不要在一个 PR 里混入无关格式化或大规模重排。

### PR 前检查

- 运行[测试与自检](/develop/testing)中的静态检查。
- 涉及 Windows 时跑 `dotnet test winapp.tests/Aurora.Windows.Tests.csproj -c Release`。
- 涉及版本/安装器时跑 `node tools/version.mjs --check` 与 `node tools/check-iss.mjs`。
- 涉及渲染时说明盒树、节点数或像素结果的变化。
- 确认没有提交 `assets/kernel.wasm`、`dist/`、`test-results/` 等生成物。

### 代码约定

| 约定 | 说明 |
| --- | --- |
| 注释语言 | 中文为主，与仓库现有风格一致 |
| 站点特判 | 不添加针对单个网站的补丁，优先在内核层解决 |
| 回退 | WASM/能力缺失时必须回退 JavaScript，不输出半成品 |
| 可观测 | 影响渲染的改动应保留或补充统计信息 |
| 依赖 | 不轻易引入新依赖；确需引入时说明体积、许可证与回退方案 |
| 平台 | Windows/macOS/iOS 能力不同，改动需说明影响范围 |

### 渲染修复的建议路径

1. 用最小 HTML/CSS 复现。
2. 判断问题在解析、选择器、级联、布局还是绘制层。
3. 在对应模块修复，而不是在 `app.js` 里做站点级绕过。
4. 如果修复涉及 WPT 行为，补一个夹具并记录修复前后的结果。
5. 在 PR 描述中附上 `getStats()` 与截图。

## 文档贡献

本站源码在 `docs/`，使用 VitePress。文档改动同样走 PR：

- 安装与配置：`docs/guide/`
- 开发者文档：`docs/develop/`
- 首页与组件：`docs/.vitepress/`

涉及行为描述时，优先引用源码或实际测试结果；不确定的平台差异要明确标注“以对应版本源码为准”。

## 教程投稿

教程类内容使用单独的 Issue 模板，需要包含：

- 教程主题与类型
- 适用 Aurora 版本与系统
- 正文（步骤、截图、注意事项）
- 可公开分享的确认

教程通过 Issue 审核后，可以进一步整理进文档站。

## 许可证

Aurora 使用 [GPL-3.0](https://github.com/ikkjz/aurora-kernel/blob/main/LICENSE)。提交贡献即表示你同意以同一许可证发布相关内容。

## 相关链接

- [仓库](https://github.com/ikkjz/aurora-kernel)
- [Issues](https://github.com/ikkjz/aurora-kernel/issues)
- [Releases](https://github.com/ikkjz/aurora-kernel/releases)
- [安全策略](https://github.com/ikkjz/aurora-kernel/blob/main/SECURITY.md)