---
title: 内置页面与自研内核
description: aurora:// 内部页面、内核示例页、真实网页包装入口与平台差异。
---

# 内置页面与自研内核

Aurora 的 Web 外壳内置了一组示例页面，用来演示自研内核的解析、样式、布局与绘制能力。它们通过 `aurora://` 内部协议或 `aurora://kernel?page=...` 查询参数访问。

## 内部页面协议

macOS 通过原生自定义协议处理器提供 `aurora://`，只读取应用包内的 `web/` 目录并阻止目录穿越；Windows 则把它映射到内置虚拟主机 `https://aurora.local`。远端页面只允许 `http(s)` 与包内 `aurora://` 资源。

| 地址 | 内容 |
| --- | --- |
| `aurora://start` | 起始页；`about:start` 等价 |
| `aurora://kernel?page=typeset` | 排版与文本示例 |
| `aurora://kernel?page=flex` | Flex 布局示例 |
| `aurora://kernel?page=forms` | 表单控件示例 |
| `aurora://kernel?page=table` | 表格示例 |
| `aurora://kernel?page=lab` | 特性实验室 |

macOS 可以从“文件 → 打开内核演示”（`⌘⇧K`）直接打开排版示例。Windows 的内核标签当前固定打开排版示例；地址栏中的 `aurora://kernel` 会映射到同一个演示页。

::: tip 内置页里的 aurora:// 链接
在起始页或内核示例页内部点击 `aurora://typeset`、`aurora://lab` 这类链接时，Web 外壳会拦截并加载对应示例。直接在外壳地址栏输入时，更稳妥的写法是 `aurora://kernel?page=<key>`。
:::

## 用自研内核加载真实网页

自研内核也可以加载真实 `http(s)` 页面。入口把目标 URL 编码后作为 `url` 参数：

```text
aurora://kernel?url=<encodeURIComponent(目标网址)>
```

例如：

```js
const target = 'https://example.com/article?id=42'
const wrapper = 'aurora://kernel?url=' + encodeURIComponent(target)
```

这条路径是**实验性**的：

- Web 外壳路径中，页面脚本会在隐藏 iframe 中执行，DOM 稳定后序列化回内核，再重新解析与渲染。
- 脚本的持续交互、表单状态与站点登录态不会像系统 WebView 那样与绘制页面保持同步。
- 遇到 `video`、`audio`、`canvas`、`frameset` 等能力缺口时，界面会显示提示条。
- 当前 macOS 代码路径不保证自动回退到系统 WebKit；需要完整兼容性时，应使用常规浏览路径。

::: warning 平台差异
真实网页包装入口主要在 macOS 外壳中实现。Windows 以内置内核演示为主，iOS 外壳也没有与桌面端等价的 `aurora://kernel?url=` 入口。跨平台行为请以对应版本的源码与实际界面为准。
:::

## 开发者面板

内置页与内核页可以打开开发者面板，查看 Aurora **自己的**文档与布局结果，而不是系统浏览器的 DOM 检查器：

- DOM 树与节点属性
- 计算样式与匹配规则
- 盒树与几何信息
- 日志、节点/盒/规则计数
- 样式、布局、绘制耗时

也可以在控制台读取统计：

```js
AuroraApp.engine.getStats()
```

返回对象包含 `load`、`firstPaint`、`style`、`layout`、`paint`、节点数、盒数等字段，适合在 Issue 中附带渲染数据。

## 下一步

- 想了解这些示例背后的模块：[架构总览](/develop/architecture)
- 想自己构建内核与 WASM：[从源码构建](/develop/build)
- 想复现渲染测试：[测试与自检](/develop/testing)