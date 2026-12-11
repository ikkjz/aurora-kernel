# Aurora 内核更新摘要：以 bilibili 首页为对照的三项渲染修复

**日期：2026 年 12 月 11 日** · **提交：`3d89a56`** · **适用读者**：内核开发者、贡献者

本轮以 `https://www.bilibili.com` 为对照站，用「Chrome 真实几何 + Aurora 盒树」逐元素比对的方式定位差异。
三处修复全部落在内核通用路径上，**没有任何站点特判**。

## 1. 沙箱半解析定稿导致整页空白

**现象**：同一页面多次加载，约六成概率得到 `boxCount=3` 的空白页。

**证据**：探针取到的沙箱序列化结果只有 1893 字节，body 停在
`<div class="browser-tip"></div><script>`，且 `document.readyState` 恒为 `loading`。
站点头部的同步外链脚本阻塞了 HTML 解析器，而旧逻辑「DOM 静默 500ms 或到达 2.2s 上限即定稿」，
把这半截文档当成了终态。

**修复**（`js/engine.js`）：定稿需同时满足三个条件，任一不满足则继续等待，上限 6.5s（硬上限 7s）：

| 判定 | 作用 |
| --- | --- |
| `readyState !== 'loading'` | 排除外链脚本阻塞解析器造成的假稳定 |
| body 非空壳（原始 HTML 主体 > 8KB 时才判断） | 排除站点脚本清空 SSR 内容后的重建窗口 |
| 沙箱网络无在途请求 | 排除数据请求未返回、动态区域尚未渲染的时机 |

## 2. `mask-image` 缺失导致轮播被整块遮住

**现象**：首屏轮播区是一整块黑色，图片不可见。

**证据**：Chrome 中 `.carousel-footer-mask` 为 `x100 y-135 580×810`，同时带
`mask-image: linear-gradient(0deg, rgb(47,50,56) 11%, transparent 20%)`——它只应露出底部薄薄一层压暗。
Aurora 的盒几何与此完全一致，但忽略遮罩，于是整块不透明色铺满轮播。

**修复**：

- `js/style.js`：解析 `mask-image` / `-webkit-mask-image`（渐变类），写入 `style.maskImage`。
- `js/paint.js`：对「纯色背景 + 无子内容 + 无圆角/边框」的装饰层，按垂直渐变把元素切成 48 条横向条带、
  逐段施加遮罩 alpha 绘制，近似浏览器「把元素绘制结果当遮罩 alpha」的效果；其余情况保持原绘制路径，避免近似造成更大偏差。

## 3. 沙箱内 XHR 与协议相对地址

**现象**：站点用 XHR（axios 等）取数据的区域长期停在加载态，顶栏登录区、动态区不渲染。

**证据**：沙箱是 `about:srcdoc` 下的隔离文档，直接发 XHR 会被 CORS 拦掉；探针还录到两类请求失败：

- `GET cannot have a body`——库对 GET 也传了空串 body，而宿主桥按规范拒绝；
- `aurora://api.bilibili.com/...`——站点用 `location.href`（沙箱里是 `aurora://kernel?…`）解析
  协议相对地址 `//api.bilibili.com/x`，被拼成了错误的主机。

**修复**（`js/engine.js`，`sandboxNetShim`）：

- 新增 `XMLHttpRequest` 垫片，与 `fetch` 一样统一转给宿主原生网络栈（不再受 sandbox CORS 限制）；
- 剥离宿主桥不接受的字段（`credentials`、`mode` 等），避免整条请求被拒绝；
- 按规范丢弃 GET/HEAD 的 body；
- 把误拼成 `aurora://<站点主机>/…` 的地址还原为页面自身的协议与主机；
- 维护在途请求计数，供上面的沙箱定稿判定使用。

## 验证

- **首屏对照**：头图、搜索框热词、轮播图/箭头/圆点、分区导航、右侧栏、卡片网格（封面、时长、播放量、UP 主）
  的位置与尺寸与 Chrome 基本一致；文档高 2012 vs Chrome 1974（Chrome 参考页含骨架屏占位）。
- **稳定性**：修复前 5 次加载有 3 次空白，修复后连续验证均返回完整页面。
- **回归**：`layout-unit` 7/7、`forms-unit`、`timeline-unit` 24/24、`resource-unit` 2/2 全绿；
  样例页 `flex` / `table` / `lab` 盒数与基线一致且 `overflow=0`；`example.com`、`baidu.com` 均无横向溢出。

## 仍存差异（非内核缺陷）

- 顶栏右侧区域偶发为空：站点要等自身 `/x/web-interface/nav` 等接口返回才渲染，沙箱没有 Cookie 罐且脚本分片到达时序每次不同。
- 轮播各 slide 的 x 坐标与 Chrome 不同：轮播自身 `transform` 状态差异，可见结果一致。
- `-webkit-box` 标题内的行内 `<a>` 盒尺寸为 0：Aurora 把行内盒几何存放在行盒 ranges 中，命中测试与绘制均正确，仅是盒树导出值与 Chrome 不同。
- JS 重页面的沙箱耗时由约 2.6s 升至 4–8s（受 6.5s 上限约束）；静态首屏仍在 0.7–0.9s 可见，首屏不被阻塞。
