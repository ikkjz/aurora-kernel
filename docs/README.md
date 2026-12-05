# Aurora 文档站

这是 Aurora 的 VitePress 文档站，源码位于 `docs/`。它同时承担三件事：

1. 项目介绍首页（渲染流水线、两条渲染路径、平台与版本）。
2. 安装与配置指南。
3. 开发者文档（架构、构建、测试、发布、共建）。

站点使用 Vue 3 + VitePress，构建产物是纯静态文件，可以部署到 GitHub Pages 或任意静态托管。

## 本地开发

```bash
cd docs
pnpm install
pnpm dev
```

默认地址：`http://localhost:5173/aurora-kernel/`。

```bash
pnpm build     # 构建到 docs/.vitepress/dist
pnpm preview   # 预览构建结果
```

> 仓库用户偏好使用 pnpm；不要用 npm 或 yarn。

## 路径前缀

VitePress 的 `base` 影响资源与内部链接前缀。默认值在 `.vitepress/config.mjs` 中：

```js
const rawBase = process.env.DOCS_BASE || '/aurora-kernel/'
```

| 部署位置 | `DOCS_BASE` |
| --- | --- |
| GitHub 项目页 `https://<user>.github.io/aurora-kernel/` | `/aurora-kernel/`（默认） |
| 用户页 `https://<user>.github.io/` | `/` |
| 自定义域名根路径 | `/` |
| 子路径 | 以 `/` 开头和结尾 |

构建时设置：

```bash
DOCS_BASE=/ pnpm build
```

## 部署到 GitHub Pages

仓库包含 `.github/workflows/docs.yml`：

- 推送到 `main` 且改动 `docs/**`、`changelog/changelog.md` 或 workflow 时触发。
- 使用 pnpm 安装依赖、`pnpm build`。
- 上传 `docs/.vitepress/dist` 并用 `actions/deploy-pages` 发布。

首次部署前，在仓库 **Settings → Pages → Source** 选择 **GitHub Actions**。如果使用自定义域名或用户页，请在 workflow 中把 `DOCS_BASE` 改成 `/`。

## 版本号

首页版本徽章与 Release CTA 不在文档里硬编码。`.vitepress/version.mjs` 会在构建时读取仓库根目录的 `changelog/changelog.md` 首节：

```markdown
## [1.4.0-pre] - 2026-12-04
```

因此发布新版本时只需要改 changelog，文档站会自动显示新版本。更新日志页面中的重点摘录需要手动维护。

## 目录结构

```text
docs/
├── .vitepress/
│   ├── config.mjs             导航、侧边栏、搜索、页脚、编辑链接
│   ├── version.mjs            从 changelog 读取版本
│   └── theme/
│       ├── index.js           注册全局组件
│       ├── custom.css         品牌色、玻璃质感、布局覆盖
│       └── components/
│           ├── PipelineFlow.vue
│           ├── PlatformCards.vue
│           ├── ReleaseCta.vue
│           └── StatsBand.vue
├── public/
│   └── aurora-logo.png        站点图标（来自 assets/aurora-logo.png）
├── guide/
│   ├── install.md
│   ├── configure.md
│   └── internal-pages.md
├── develop/
│   ├── architecture.md
│   ├── build.md
│   ├── testing.md
│   ├── release.md
│   └── contributing.md
├── changelog.md
├── index.md
└── README.md                  本文件，已在 config 中排除出站点
```

## 编辑约定

- 新增页面放在 `guide/` 或 `develop/`，并在 `.vitepress/config.mjs` 的 `sidebar` 中登记。
- 内部链接使用以 `/` 开头的站点路径，例如 `/guide/install`，VitePress 会自动加 base。
- 首页自定义区块使用 `.aurora-section`、`.aurora-section-head`、`.aurora-kicker` 等类名。
- 组件内链接使用 `withBase('/path')`，不要手写 base。
- 不要把版本号、下载 URL 或平台路径硬编码到多个页面；优先链接 changelog 或 Releases。
- 涉及平台行为差异时明确标注“以对应版本源码为准”。

## 内容来源

- `README.md`、`PROJECT_SUMMARY.md`、`UI-ROADMAP.md`、`M5-REPORT.md`
- `changelog/changelog.md`
- `installer/Aurora.iss`、`macapp/build.sh`、`iosapp/build.sh`
- `js/app.js`、`js/passwords.js`、`native` 外壳源码

写文档时以当前源码为准；历史报告中的结论如果与代码不一致，优先相信代码，并在文档里写清边界。