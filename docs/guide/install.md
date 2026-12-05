---
title: 安装 Aurora
description: Windows、macOS 与 iOS 的安装包下载、系统要求、首次启动与卸载说明。
---

# 安装 Aurora

Aurora 的官方安装包只从 [GitHub Releases](https://github.com/ikkjz/aurora-kernel/releases) 发布。版本号与 Release 正文以仓库的 [`changelog/changelog.md`](https://github.com/ikkjz/aurora-kernel/blob/main/changelog/changelog.md) 为准；本站首页与页脚的版本号也会自动读取该文件。

> 项目不提供 Windows 便携 ZIP，也不提供 `SHA256SUMS`。请以 Releases 页面列出的资产为准，不要从第三方转载站下载。

## 选择平台

| 平台 | 安装格式 | 系统要求 | 备注 |
| --- | --- | --- | --- |
| Windows | Inno Setup EXE | Windows 10 / 11 x64 + Microsoft Edge WebView2 Runtime | 按用户安装，默认无需管理员权限 |
| macOS | DMG | macOS 11+ | ad-hoc 签名，未做 Apple 公证 |
| iOS | 未签名 IPA | iOS 14+ | 侧载前必须使用自己的证书重签 |

## Windows

### 系统要求

- Windows 10 或 Windows 11，x64。
- [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/edge/webview2/)。安装器会检测缺失并尝试自动安装。
- 安装包不要求管理员权限，默认安装到 `%LOCALAPPDATA%\Programs\Aurora`。

### 安装步骤

1. 打开 [Releases](https://github.com/ikkjz/aurora-kernel/releases)，下载最新的 `Aurora-Setup-<版本号>-x64.exe`。
2. 运行安装程序。安装器会先检查 WebView2 Runtime；缺失时会在后台运行随包的 `MicrosoftEdgeWebview2Setup.exe`。
3. 如果 WebView2 自动安装失败，安装器会询问是否打开微软下载页，并中止本次安装。先手动安装 Runtime，再重新运行安装器。
4. 按向导完成安装。开始菜单会创建 Aurora 项；桌面快捷方式是可选项，默认不勾选。
5. 启动 Aurora。首次打开会进入起始页。

::: tip 安装位置与升级
默认路径是 `%LOCALAPPDATA%\Programs\Aurora`。使用同一 AppId 的新安装包会覆盖升级，用户数据保存在 `%LOCALAPPDATA%\Aurora`，通常不会被升级清除。
:::

::: warning SmartScreen 提示
安装包未做代码签名，Windows SmartScreen 可能显示“未知发布者”。确认文件来自官方 Releases 后，可以选择“更多信息 → 仍要运行”。
:::

### WebView2 故障排查

如果启动后出现空白窗口或 WebView2 初始化错误：

1. 打开“设置 → 应用 → 已安装的应用”，确认存在 **Microsoft Edge WebView2 Runtime**。
2. 若不存在，从[微软官方页面](https://developer.microsoft.com/edge/webview2/)安装 Evergreen Bootstrapper。
3. 安装完成后重启 Aurora；仍有问题时重启系统再试。

## macOS

### 系统要求

- macOS 11 或更高版本。
- 不需要单独安装 WebKit 运行时；系统自带 `WKWebView`。
- 从源码构建需要 Xcode Command Line Tools；使用安装包则不需要。

### 安装步骤

1. 从 [Releases](https://github.com/ikkjz/aurora-kernel/releases) 下载 `Aurora-macos.dmg`。
2. 双击打开 DMG，把 `Aurora.app` 拖到“应用程序”文件夹。
3. 第一次启动时，如果系统提示无法验证开发者，右键点击 `Aurora.app` 选择“打开”，或到“系统设置 → 隐私与安全性”中点击“仍要打开”。
4. 启动后从菜单“文件 → 打开内核演示”（`⌘⇧K`）可以进入自研内核示例页。

::: warning 未公证的 ad-hoc 签名
CI 产出的应用使用 ad-hoc 签名，没有经过 Apple 公证，因此 Gatekeeper 可能拦截首次启动。这是预期行为，不代表安装包损坏。
:::

如果系统提示应用“已损坏，无法打开”，通常是因为下载隔离属性。**仅在确认文件来自官方 Releases 时**，可以执行：

```bash
xattr -dr com.apple.quarantine /Applications/Aurora.app
```

然后重新启动应用。

## iOS

### 系统要求

- iOS 14 或更高版本。
- 安装包为**未签名 IPA**，不能直接双击安装，也不能直接拖进模拟器当正式包使用。
- 需要一个可用的 Apple ID 与侧载工具（Xcode、AltStore、Sideloadly 等），或使用自己的开发者证书重签。

### 安装步骤

1. 从 [Releases](https://github.com/ikkjz/aurora-kernel/releases) 下载 `Aurora-iOS-unsigned.ipa`。
2. 用你信任的侧载工具导入 IPA，并使用自己的 Apple ID 或开发者证书重签。
3. 安装完成后，在“设置 → 通用 → VPN 与设备管理”中信任对应的开发者证书。
4. 打开 Aurora。iOS 版本主要用于外壳与内核链路验证，功能完整度低于桌面端。

::: danger 未签名 IPA 的边界
CI 只产出未签名 IPA；构建脚本里的 `codesign --sign -` 是临时签名，不构成可分发的正式签名。重签、证书有效期与设备授权由你自己的 Apple 账号决定。
:::

## 从源码运行

如果你更想直接运行源码，最短路径如下。完整依赖、WASM 与安装包构建见[从源码构建](/develop/build)。

```powershell
# Windows：需要 .NET 8 SDK 与 WebView2 Runtime
dotnet publish winapp/Aurora.Windows.csproj -c Release -r win-x64 --self-contained true -o dist/windows-x64
.\dist\windows-x64\Aurora.exe
```

```bash
# macOS：需要 Xcode Command Line Tools
./macapp/build.sh
open dist/Aurora.app
```

```bash
# iOS 模拟器构建验证；真机 IPA 需要后续重签
./iosapp/build.sh simulator   # 模拟器
./iosapp/build.sh             # 未签名 IPA
```

## 第一次启动检查

- 桌面端打开设置（地址栏右侧齿轮）→“关于”，确认显示的版本号与 Release 一致。
- 桌面端在地址栏输入 `aurora://kernel?page=lab`，确认自研内核示例页可以正常渲染。
- macOS 可以按 `⌘⇧K` 直接打开内核演示。
- 需要查看渲染统计时，打开开发者面板或使用 `getStats()` 探针，具体见[测试与自检](/develop/testing)。

## 更新与卸载

| 平台 | 更新 | 卸载 |
| --- | --- | --- |
| Windows | 下载新安装包覆盖安装 | 设置 → 应用 → 已安装的应用 → Aurora → 卸载 |
| macOS | 下载新 DMG，替换“应用程序”中的 `Aurora.app` | 将 `Aurora.app` 移到废纸篓 |
| iOS | 用侧载工具重签并覆盖安装 | 长按图标删除应用 |

卸载应用不一定会删除用户数据。Windows 的会话与历史位于 `%LOCALAPPDATA%\Aurora`；macOS 的偏好保存在 `com.aurora.engine` 域；需要彻底清理时请参考[配置 Aurora](/guide/configure#数据与重置)。