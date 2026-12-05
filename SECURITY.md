# Security Policy

Aurora Browser & Kernel ("Aurora") is an experimental, cross-platform browser project. It combines native shells for Windows, macOS and iOS, a JavaScript rendering engine, and an optional C++/WebAssembly computation layer. Aurora processes untrusted web content, so security reports are welcome and taken seriously.

This policy covers the source code in this repository, official builds, and installers published through GitHub Releases. It does not cover modified or third-party builds.

## Supported Versions

Security fixes are published through GitHub Releases. Version numbers and release notes are sourced from `changelog/changelog.md`.

| Version | Supported | Notes |
| --- | --- | --- |
| 1.4.x (including `1.4.0-pre`) | :white_check_mark: | Current development line; fixes land here first |
| 1.3.x | :warning: | Previous stable release; backports are evaluated only for severe, reproducible issues |
| ≤ 1.2.x | :x: | No longer supported; please upgrade |

Pre-release builds are intended for testing and may change quickly. When reporting, please note whether the issue also affects the latest stable release.

## Reporting a Vulnerability

Please do not disclose vulnerability details in a public issue, discussion, or social media before coordinated disclosure.

**Preferred channel: GitHub private vulnerability reporting**

https://github.com/ikkjz/aurora-kernel/security/advisories/new

If that entry is unavailable, contact the maintainer privately through https://ikkjz.com or i-kf@mail.ikekj.top . If you cannot establish a private channel, open an issue titled `[Security] Request private contact` containing no vulnerability details.

Please include, where possible:

- Aurora version and commit/build identifier (Settings → About)
- Operating system and version; platform shell (Windows / macOS / iOS)
- Whether WASM, native painting, or other optional modes are enabled
- Affected URL, HTML/CSS sample, or a minimal proof of concept
- Reproduction steps, observed behavior, and expected behavior
- Security impact and the conditions an attacker needs
- Logs, crash reports, and screenshots (remove personal data first)
- Whether you intend to disclose publicly, and your proposed timeline

Please test only accounts, devices, and sites that you own or are authorized to test. Do not access other users' data, destroy data, or disrupt service availability. We treat good-faith security research conducted under these conditions as authorized.

What to expect:

- We aim to acknowledge receipt within 5 business days.
- We aim to provide an initial assessment within 10 business days.
- We will update you when triage or fix progress changes.
- If accepted: we will fix the issue in a supported version, publish a GitHub Security Advisory and release notes, and credit you unless you prefer to remain anonymous. A CVE will be requested when appropriate.
- If declined: we will explain why and, when relevant, suggest reporting the issue upstream.
- No cash bug bounty is currently offered. Credit is given in the advisory or release notes.

Disclosure: we aim to publish a fix and advisory within 90 days of confirming the issue, or sooner once a fixed release is available. We will coordinate the publication date with you and credit you according to your preference.

## Scope

### In scope

- **Custom renderer:** memory corruption or out-of-bounds access, parser/layout infinite loops, stack exhaustion, sandbox escape, or code execution caused by malicious HTML, CSS, images, or fonts.
- **JavaScript/WASM boundary:** `js/kernel.js` ABI handling, C++/WASM validation and fallback, the host-side QuickJS page-script runtime and DOM bridge, and memory-safety or isolation issues in these components.
- **Native shells and bridges:** bypassing bridge origin/trust checks; exposing native APIs to remote pages; arbitrary file read/write; command execution; URL-scheme or navigation abuse; download path traversal; permission-prompt bypass.
- **Network and privacy:** TLS/certificate validation, credential or request-body leakage across redirects, cross-origin data exposure, cookie/session isolation bypass, history or thumbnail leakage, and SSRF/local-network access from remote content.
- **Installers and updates:** tampering with official installers, download/update integrity, unsafe extraction, or privileged operations.

### Out of scope

- Vulnerabilities in WebKit, WebView2/Chromium, .NET, Swift/UIKit/AppKit, QuickJS upstream, or other third-party components, unless Aurora's integration amplifies the impact.
- Vulnerabilities in websites displayed by Aurora, or content-level phishing and scams.
- Rendering differences or unsupported web standards without an impact on a trust boundary.
- Issues requiring physical access, an unlocked device, root/jailbreak, a debugger, or a modified build.
- Volumetric or brute-force DoS, scanner output without reproducible impact, and hardening suggestions without an exploitable path.
- Social engineering, and the built-in AI chat demo (local templates; no model service is connected).

## Known Design Boundaries

The following are documented design characteristics, not vulnerabilities by themselves:

- Site scripts may run in a hidden iframe inside the host WebView and/or in the host-side QuickJS runtime. The resulting DOM is snapshotted into the custom engine; this is not a continuously synchronized, general-purpose JavaScript runtime.
- macOS native resource loading uses an isolated ephemeral `URLSession` and does not share cookies or login state with `WKWebView`. Some Windows fetch/download paths use native `HttpClient`.
- The custom engine is still hosted by WKWebView on macOS/iOS and WebView2 on Windows. Aurora does not add an OS-level sandbox beyond the platform's process model.
- WASM is optional and falls back to JavaScript. Disabling WASM is not, by itself, a security fix.
- Windows builds require the Microsoft Edge WebView2 Runtime, which is updated independently by Microsoft.
- The custom engine implements a subset of web standards; rendering differences alone are not security vulnerabilities.

## Safe Usage

- Download installers only from GitHub Releases.
- Keep the operating system, WebView2 Runtime, and Aurora up to date.
- Treat pre-release builds as test builds, not as a hardened environment for sensitive browsing.
- Report suspected vulnerabilities privately.

---

# 安全策略

Aurora Browser & Kernel（以下简称 Aurora）是一个实验性跨平台浏览器项目，包含 Windows、macOS、iOS 原生外壳、JavaScript 渲染内核，以及可选的 C++/WebAssembly 计算层。Aurora 会处理不可信的网页内容，我们欢迎并重视安全漏洞报告。

本策略适用于本仓库源码、官方构建，以及通过 GitHub Releases 发布的安装包；不适用于第三方修改版或非官方分发渠道。

## 支持的版本

安全修复通过 GitHub Releases 发布，版本号与发布说明以 `changelog/changelog.md` 为准。

| 版本 | 支持状态 | 说明 |
| --- | --- | --- |
| 1.4.x（含 `1.4.0-pre`） | :white_check_mark: | 当前开发线，安全修复优先合入 |
| 1.3.x | :warning: | 上一稳定版，仅对严重且可复现的问题评估回补 |
| ≤ 1.2.x | :x: | 已停止支持，请升级 |

预发布版本用于测试，更新较快。报告时请尽量说明问题是否也影响最新稳定版。

## 报告漏洞

在双方完成协调披露前，请不要在公开 Issue、讨论区或社交平台披露漏洞细节。

**首选渠道：GitHub 私密漏洞报告**

https://github.com/ikkjz/aurora-kernel/security/advisories/new

如果该入口不可用，请通过维护者网站 https://ikkjz.com或i-kf@mail.ikekj.top 私下联系。若仍无法建立私密渠道，可新建标题为 `[安全] 请求私下联系渠道` 的 Issue，正文不要包含任何漏洞细节。

报告中请尽量包含：

- Aurora 版本与提交/构建标识（设置 → 关于）
- 操作系统与版本，以及平台外壳（Windows / macOS / iOS）
- 是否启用 WASM、原生绘制等可选模式
- 受影响的 URL、HTML/CSS 样例或最小 PoC
- 复现步骤、实际结果与预期结果
- 安全影响，以及攻击者需要具备的条件
- 日志、崩溃报告、截图（请先移除个人信息）
- 是否计划公开披露及预计时间

请仅测试你拥有或获得授权的账号、设备和站点；不要访问他人数据、破坏数据或影响服务可用性。对于符合上述条件的善意安全研究，我们将其视为授权测试。

处理流程：

- 目标是在 5 个工作日内确认收到。
- 目标是在 10 个工作日内给出初步评估。
- 状态变化（确认、修复、发布）时会同步进展。
- 接受：在受支持版本中修复，发布 GitHub Security Advisory 与 Release 说明；除你要求匿名外，会在公告中致谢。必要时申请 CVE。
- 拒绝：说明原因；若属于上游组件问题，会建议向上游报告。
- 本项目暂不提供现金奖励；致谢会出现在安全公告或发布说明中。

披露原则：目标是在确认问题后 90 天内完成修复与公告；若修复版本提前发布，可提前披露。公布前会与你协调时间，并按你的意愿署名或匿名。

## 报告范围

### 在范围内

- **自研渲染内核：** 恶意 HTML、CSS、图片或字体导致的越界访问、内存破坏、解析/布局死循环、栈耗尽、沙箱逃逸或代码执行。
- **JavaScript/WASM 边界：** `js/kernel.js` 的 ABI 处理、C++/WASM 校验与回退、宿主侧 QuickJS 页面脚本运行时与 DOM 桥，以及这些组件的内存安全或隔离问题。
- **原生外壳与桥接：** 绕过桥接的来源/信任校验、向远程页面暴露原生接口、任意文件读写、命令执行、URL scheme 或导航滥用、下载路径穿越、权限弹窗绕过。
- **网络与隐私：** TLS/证书校验、重定向导致的凭据或请求体泄漏、跨源数据暴露、Cookie/会话隔离绕过、历史/缩略图泄漏、远程内容访问本机网络（SSRF）。
- **安装与更新：** 官方安装包被篡改、下载/更新完整性、危险解压或提权操作。

### 不在范围内

- WebKit、WebView2/Chromium、.NET、Swift/UIKit/AppKit、QuickJS 等上游组件本身的漏洞；但若 Aurora 的集成方式放大了影响，仍请报告。
- Aurora 所展示网站自身的漏洞，或页面内容层面的钓鱼、诈骗。
- 仅涉及 Web 标准支持差异或渲染不一致、且不跨越信任边界的问题。
- 需要物理接触、已解锁设备、root/越狱、调试器，或使用修改版才能触发的问题。
- 纯流量型或暴力 DoS、没有可复现影响的扫描器报告、缺少实际利用路径的加固建议。
- 社会工程，以及内置 AI 对话演示（本地模板生成，未连接模型服务）。

## 已知设计边界

以下为已记录的设计特征，本身不视为漏洞：

- 站点脚本可能在宿主 WebView 的隐藏 iframe 中执行，也可能在宿主侧 QuickJS 运行时中执行；结果 DOM 会被快照回自研内核。它不是持续同步的通用 JavaScript 运行时。
- macOS 原生资源加载使用独立的 ephemeral `URLSession`，不与 `WKWebView` 共享 Cookie 或登录态；Windows 的部分 fetch/下载路径使用原生 `HttpClient`。
- 自研内核仍由 macOS/iOS 的 WKWebView 与 Windows 的 WebView2 承载；Aurora 未在平台进程模型之外额外提供 OS 级沙箱。
- WASM 是可选的，失败时会回退到 JavaScript；关闭 WASM 本身不构成安全修复。
- Windows 版本依赖 Microsoft Edge WebView2 Runtime，后者由微软独立更新。
- 自研内核只实现 Web 标准的一个子集，单纯的渲染差异不是安全漏洞。

## 安全使用建议

- 只从 GitHub Releases 下载安装包。
- 及时更新操作系统、WebView2 Runtime 与 Aurora。
- 将预发布版视为测试版本，不要用于处理敏感事务。
- 发现疑似漏洞时请私下报告。
