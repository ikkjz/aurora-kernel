# DEPRECATED / 已废弃：仅作为历史实现归档，不再用于构建或发布。
# 当前 Windows 正式安装器仅使用 Inno Setup（installer/Aurora.iss）。
# Aurora 安装向导
# 无需预装 .NET：自动测速选择最快线路下载 .NET 8 桌面运行时，
# 并部署内置的 Aurora 应用包，创建快捷方式后自动启动。
# 目标环境：Windows 10/11 x64（自带 Windows PowerShell 5.1 与 Edge WebView2 Runtime）
# 本文件为模板：__LOGO_B64__ / __APP_B64__ 由 build-setup.ps1 注入实际数据。

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()

$logPath = Join-Path $env:TEMP 'Aurora-Setup.log'
function Log([string]$msg) {
    $line = "[{0}] {1}" -f (Get-Date -Format 'HH:mm:ss'), $msg
    Add-Content -Path $logPath -Value $line
    # 同步输出到窗口日志框（若已创建）
    if ($script:logBox -and -not $script:logBox.IsDisposed) {
        $script:logBox.AppendText($line + [Environment]::NewLine)
        $script:logBox.SelectionStart = $script:logBox.TextLength
        $script:logBox.ScrollToCaret()
    }
}

# 安装运行时必须管理员权限；脚本方式启动时自动提权重启自身
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$isAdmin = (New-Object Security.Principal.WindowsPrincipal($identity)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin -and $PSCommandPath) {
    try {
        Start-Process powershell -Verb RunAs -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-File', "`"$PSCommandPath`"")
    } catch { }
    exit
}

$LogoB64 = '__LOGO_B64__'
$AppB64  = '__APP_B64__'

$runtimeCandidates = @(
    '8.0.17', '8.0.16', '8.0.15', '8.0.14', '8.0.12', '8.0.11'
)
$routeTemplates = @(
    @{ Name = '微软新CDN';  Url = 'https://builds.dotnet.microsoft.com/dotnet/WindowsDesktop/{0}/windowsdesktop-runtime-{0}-win-x64.exe' },
    @{ Name = '微软CDN';   Url = 'https://dotnetcli.azureedge.net/dotnet/WindowsDesktop/{0}/windowsdesktop-runtime-{0}-win-x64.exe' },
    @{ Name = '官方源';    Url = 'https://aka.ms/dotnet/8.0/windowsdesktop-runtime-win-x64.exe' }
)

$appDir = Join-Path $env:LOCALAPPDATA 'Aurora\App'
$rtExe  = Join-Path $env:TEMP 'windowsdesktop-runtime-win-x64.exe'

function Test-DotNetDesktop8 {
    $shared = Join-Path ${env:ProgramFiles} 'dotnet\shared\Microsoft.WindowsDesktop.App'
    if (-not (Test-Path $shared)) { return $false }
    return (@(Get-ChildItem $shared -Directory | Where-Object { $_.Name -like '8.0.*' }).Count -gt 0)
}

# ---- 测速：对每条线路取 1MB 样本并校验实际字节数，按速度排序返回候选列表 ----
function Probe-Routes {
    $results = @()
    foreach ($route in $routeTemplates) {
        Log ("probe begin: " + $route.Name)
        $urls = @()
        if ($route.Url -match '\{0\}') {
            foreach ($v in $runtimeCandidates) {
                $u = $route.Url -f $v
                $t = & curl.exe -s -o NUL -w "%{time_total} %{http_code} %{size_download}" --max-time 10 -r 0-1048575 -L $u 2>$null
                if ($t -match ' 000 ') {
                    # 连接层瞬时故障（TLS 抖动）：同线路立即重试一次
                    $t = & curl.exe -s -o NUL -w "%{time_total} %{http_code} %{size_download}" --max-time 10 -r 0-1048575 -L $u 2>$null
                }
                if ($t -match '^([\d\.]+) (200|206) (\d+)$' -and [int64]$Matches[3] -ge 900000) {
                    $urls += @{ Version = $v; Url = $u; Seconds = [double]$Matches[1] }
                    break
                }
                Log ("probe miss: " + $route.Name + " v" + $v + " resp=[" + $t + "]")
                # 非 404 类确定响应则整线跳过；404 继续试下一版本
                if ($t -notmatch ' (200|206|404) ') { break }
            }
        } else {
            $t = & curl.exe -s -o NUL -w "%{time_total} %{http_code} %{size_download}" --max-time 20 -r 0-1048575 -L $route.Url 2>$null
            if ($t -match '^([\d\.]+) (200|206) (\d+)$' -and [int64]$Matches[3] -ge 900000) {
                $urls += @{ Version = 'latest'; Url = $route.Url; Seconds = [double]$Matches[1] }
            } else {
                Log ("probe miss: " + $route.Name + " resp=[" + $t + "]")
            }
        }
        foreach ($u in $urls) {
            $results += [pscustomobject]@{ Name = $route.Name; Url = $u.Url; Version = $u.Version; Seconds = $u.Seconds }
            Log ("probe {0} v{1} => {2}s" -f $route.Name, $u.Version, $u.Seconds)
        }
        [System.Windows.Forms.Application]::DoEvents()
    }
    if ($results.Count -eq 0) { return @() }
    return @($results | Sort-Object Seconds)
}

# ---- 从当前线路启动运行时下载 ----
function Start-RtDownload {
    # 文件被占用时换备用文件名，避免删除失败
    $target = $rtExe
    if (Test-Path $rtExe) {
        if ((Get-Item $rtExe).Length -ge 40MB) {
            # 已下载完整：直接复用
            $script:rtTarget = $rtExe
            $script:reuse = $true
            return
        }
        Remove-Item $rtExe -Force -ErrorAction SilentlyContinue
        if (Test-Path $rtExe) {
            $target = Join-Path $env:TEMP ('windowsdesktop-runtime-win-x64-' + (Get-Random) + '.exe')
            Log ('temp file locked, use alternate: ' + $target)
        }
    }
    $script:reuse = $false
    $script:rtTarget = $target
    Log ("download start via " + $script:best.Name + " : " + $script:best.Url)
    $script:proc = Start-Process curl.exe -ArgumentList @(
        '-L','--retry','4','--retry-delay','3','--retry-all-errors',
        '--speed-limit','51200','--speed-time','20',
        '-s','-S','-o',"`"$target`"","$($script:best.Url)"
    ) -WindowStyle Hidden -PassThru
    Set-Status ('正在通过最快线路下载运行时（' + $script:best.Name + '）…')
    Set-Detail '约 55 MB，进度：0%'
    $bar.Value = 10
}

# ---- 启动运行时静默安装 ----
function Start-RtInstall {
    $bar.Value = 50
    Set-Status '正在安装 .NET 8 桌面运行时…'
    Set-Detail ('来源：' + $script:best.Name)
    $script:proc = Start-Process $script:rtTarget -ArgumentList @('/install','/quiet','/norestart') -PassThru
}

# ---- 界面 ----
$form = New-Object System.Windows.Forms.Form
$form.Text = 'Aurora 安装向导'
$form.ClientSize = New-Object System.Drawing.Size(520, 472)
$form.FormBorderStyle = 'FixedSingle'
$form.MaximizeBox = $false
$form.StartPosition = 'CenterScreen'
$form.BackColor = [System.Drawing.Color]::White

$logoBytes = [Convert]::FromBase64String($LogoB64)
$ms = New-Object System.IO.MemoryStream(,$logoBytes)
$pictureBox = New-Object System.Windows.Forms.PictureBox
$pictureBox.Image = [System.Drawing.Image]::FromStream($ms)
$pictureBox.SizeMode = 'Zoom'
$pictureBox.SetBounds(212, 34, 96, 96)
$form.Controls.Add($pictureBox)

$title = New-Object System.Windows.Forms.Label
$title.Text = 'Aurora 浏览器'
$title.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 15, [System.Drawing.FontStyle]::Bold)
$title.TextAlign = 'MiddleCenter'
$title.ForeColor = [System.Drawing.ColorTranslator]::FromHtml('#242A35')
$title.SetBounds(0, 146, 520, 32)
$form.Controls.Add($title)

$status = New-Object System.Windows.Forms.Label
$status.Text = '正在配置环境…'
$status.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 10)
$status.TextAlign = 'MiddleCenter'
$status.ForeColor = [System.Drawing.ColorTranslator]::FromHtml('#5B6472')
$status.SetBounds(0, 196, 520, 26)
$form.Controls.Add($status)

$detail = New-Object System.Windows.Forms.Label
$detail.Text = ''
$detail.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 8)
$detail.TextAlign = 'MiddleCenter'
$detail.ForeColor = [System.Drawing.ColorTranslator]::FromHtml('#98A1B0')
$detail.SetBounds(20, 224, 480, 20)
$form.Controls.Add($detail)

$bar = New-Object System.Windows.Forms.ProgressBar
$bar.Style = 'Continuous'
$bar.SetBounds(60, 252, 400, 8)
$form.Controls.Add($bar)

# 实时日志框
$script:logBox = New-Object System.Windows.Forms.TextBox
$script:logBox.Multiline = $true
$script:logBox.ReadOnly = $true
$script:logBox.ScrollBars = 'Vertical'
$script:logBox.BackColor = [System.Drawing.Color]::White
$script:logBox.ForeColor = [System.Drawing.ColorTranslator]::FromHtml('#5B6472')
$script:logBox.Font = New-Object System.Drawing.Font('Consolas', 8.5)
$script:logBox.BorderStyle = 'FixedSingle'
$script:logBox.SetBounds(20, 274, 480, 178)
$form.Controls.Add($script:logBox)

# ---- 状态机 ----
$script:step = 0
$script:proc = $null
$script:best = $null
$script:routes = @()
$script:routeIdx = 0
$script:probeTries = 0
$script:retryAt = $null
$script:uacRetry = 0
$script:rtTarget = $rtExe
$script:reuse = $false
$script:failed = $false

function Set-Status([string]$text) { $status.Text = $text; [System.Windows.Forms.Application]::DoEvents() }
function Set-Detail([string]$text) { $detail.Text = $text; [System.Windows.Forms.Application]::DoEvents() }

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 250
$timer.Add_Tick({
    if ($script:busy -or $script:failed) { return }
    $script:busy = $true
    try {
        switch ($script:step) {
            0 {
                $script:step = 1
                Log 'step1: check runtime'
                if (Test-DotNetDesktop8) {
                    Set-Status '检测到 .NET 8 桌面运行时，跳过安装'
                    Log 'runtime present, skip download'
                    $bar.Value = 55
                    $script:step = 4
                } else {
                    Set-Status '正在测速下载线路…'
                    $script:step = 2
                }
            }
            1 { $script:step = 2 }
            2 {
                if ($script:retryAt -and (Get-Date) -lt $script:retryAt) { return }
                # 缓存完整包直接复用，跳过测速与下载
                if ((Test-Path $rtExe) -and (Get-Item $rtExe).Length -ge 40MB) {
                    Log 'reuse cached runtime installer, skip probe/download'
                    $script:rtTarget = $rtExe
                    $script:best = @{ Name = '本地缓存' }
                    Start-RtInstall
                    $script:step = 4
                    return
                }
                Set-Detail '正在比较 微软新CDN / 微软CDN / 官方源…'
                $script:routes = Probe-Routes
                if ($script:routes.Count -eq 0) {
                    $script:probeTries++
                    if ($script:probeTries -ge 8) { throw '网络连接不稳定，所有线路均不可用，请稍后重试' }
                    Log ("all routes failed, auto retry " + $script:probeTries)
                    Set-Status ('网络波动，正在重试探测线路（第 ' + $script:probeTries + ' 次）…')
                    $script:retryAt = (Get-Date).AddSeconds(5)
                    return
                }
                $script:retryAt = $null
                $script:routeIdx = 0
                $script:best = $script:routes[0]
                Log ("route candidates: " + (($script:routes | ForEach-Object { "$($_.Name)=$($_.Seconds)s" }) -join ', '))
                Start-RtDownload
                if ($script:reuse) { Start-RtInstall; $script:step = 4 } else { $script:step = 3 }
            }
            3 {
                if ($script:proc.HasExited) {
                    Log ("curl exited code=" + $script:proc.ExitCode)
                    $size = if (Test-Path $script:rtTarget) { (Get-Item $script:rtTarget).Length } else { 0 }
                    if ($size -ge 40MB) {
                        Log ("runtime downloaded: {0} MB via {1}" -f [math]::Round($size/1MB,1), $script:best.Name)
                        Start-RtInstall
                        $script:step = 4
                    } elseif ($script:routeIdx + 1 -lt $script:routes.Count) {
                        # 当前线路下载不完整，自动切换下一条
                        $script:routeIdx++
                        $script:best = $script:routes[$script:routeIdx]
                        Log ("route {0} incomplete ({1}B), switch to {2}" -f $script:best.Name, $size, $script:routes[$script:routeIdx].Name)
                        Set-Status ('线路不稳定，切换到：' + $script:best.Name)
                        Start-RtDownload
                    } else {
                        throw ("运行时下载不完整（{0} 字节），请重试" -f $size)
                    }
                } else {
                    $size = if (Test-Path $script:rtTarget) { (Get-Item $script:rtTarget).Length } else { 0 }
                    $pct = [math]::Min(45, 10 + [int]($size / 55MB * 35))
                    $bar.Value = $pct
                    Set-Detail ('运行时下载 ' + [math]::Round($size/1MB,1) + ' MB / 约 55 MB（' + [math]::Min(99, [int]($size / 55MB * 100)) + '%）· ' + $script:best.Name)
                }
            }
            4 {
                if ($null -ne $script:proc) {
                    if (-not $script:proc.HasExited) { return }
                    $code = $script:proc.ExitCode
                    $script:proc = $null
                    # 1602 = 用户取消了 UAC 授权，自动重试一次并提示
                    if ($code -eq 1602 -and $script:uacRetry -lt 1) {
                        $script:uacRetry++
                        Log 'runtime install cancelled (1602), retry once'
                        Set-Status '安装被取消，正在重试——请在弹窗中点击【是】'
                        $script:proc = Start-Process $script:rtTarget -ArgumentList @('/install','/quiet','/norestart') -PassThru
                        return
                    }
                    if ($code -ne 0 -and $code -ne 3010 -and $code -ne 1638) { throw ("运行时安装失败（退出码 {0}，若为 1602 请在用户账户控制弹窗点击【是】）" -f $code) }
                    Log "runtime install exit=$code"
                }
                if (Test-DotNetDesktop8) {
                    Set-Status '正在部署 Aurora…'
                    $bar.Value = 70
                    Log 'deploy: begin'
                    if (Test-Path $appDir) { Remove-Item $appDir -Recurse -Force }
                    New-Item -ItemType Directory -Path $appDir -Force | Out-Null
                    $zipPath = Join-Path $env:TEMP 'Aurora-app.zip'
                    [IO.File]::WriteAllBytes($zipPath, [Convert]::FromBase64String($AppB64))
                    Log ('deploy: zip written ' + (Get-Item $zipPath).Length + 'B')
                    Add-Type -AssemblyName System.IO.Compression.FileSystem
                    [System.IO.Compression.ZipFile]::ExtractToDirectory($zipPath, $appDir)
                    Log 'deploy: extracted'
                    Remove-Item $zipPath -Force
                    # 由内置 logo 生成 ico 供快捷方式使用（仓库 exe 内嵌 ico 帧已损坏，待上游修复）
                    try {
                        $logoMs = New-Object IO.MemoryStream(,[Convert]::FromBase64String($LogoB64))
                        $srcImg = [System.Drawing.Image]::FromStream($logoMs)
                        $bmp256 = New-Object System.Drawing.Bitmap($srcImg, 256, 256)
                        $pngMs = New-Object IO.MemoryStream
                        $bmp256.Save($pngMs, [System.Drawing.Imaging.ImageFormat]::Png)
                        $pngB = $pngMs.ToArray()
                        $icoMs = New-Object IO.MemoryStream
                        $bw = New-Object IO.BinaryWriter($icoMs)
                        $bw.Write([UInt16]0); $bw.Write([UInt16]1); $bw.Write([UInt16]1)
                        $bw.Write([Byte]0); $bw.Write([Byte]0); $bw.Write([Byte]0); $bw.Write([Byte]0)
                        $bw.Write([UInt16]1); $bw.Write([UInt16]32)
                        $bw.Write([UInt32]$pngB.Length); $bw.Write([UInt32]22)
                        $bw.Write($pngB); $bw.Flush()
                        [IO.File]::WriteAllBytes((Join-Path $appDir 'aurora.ico'), $icoMs.ToArray())
                        $icoPath = Join-Path $appDir 'aurora.ico'
                        Log 'deploy: ico generated for shortcuts'
                    } catch {
                        Log ('deploy: ico gen failed, fallback exe icon')
                        $icoPath = $null
                    }
                    $bar.Value = 85
                    $shell = New-Object -ComObject WScript.Shell
                    foreach ($lnkPath in @(
                        (Join-Path ([Environment]::GetFolderPath('Desktop')) 'Aurora 浏览器.lnk'),
                        (Join-Path (Join-Path ([Environment]::GetFolderPath('StartMenu')) 'Programs') 'Aurora 浏览器.lnk')
                    )) {
                        $lnk = $shell.CreateShortcut($lnkPath)
                        $lnk.TargetPath = (Join-Path $appDir 'Aurora.exe')
                        $lnk.WorkingDirectory = $appDir
                        if ($icoPath) { $lnk.IconLocation = $icoPath + ',0' }
                        else { $lnk.IconLocation = (Join-Path $appDir 'Aurora.exe') + ',0' }
                        $lnk.Save()
                    }
                    Log 'shortcuts created'
                    # 尽力固定到任务栏（Win10 1809+ 无官方 API，部分系统会静默失败；
                    # 失败时用户仍可在开始菜单/桌面快捷方式上右键手动固定）
                    try {
                        $startMn = Join-Path (Join-Path ([Environment]::GetFolderPath('StartMenu')) 'Programs') 'Aurora 浏览器.lnk'
                        $shellApp = New-Object -ComObject Shell.Application
                        $folder = $shellApp.Namespace((Split-Path $startMn))
                        $item = $folder.ParseName((Split-Path $startMn -Leaf))
                        $item.InvokeVerb('taskbarpin')
                        Log 'taskbar pin verb invoked (best-effort)'
                    } catch {
                        Log ('taskbar pin unavailable: ' + $_.Exception.Message)
                    }
                    $bar.Value = 100
                    Set-Status '安装完成！Aurora 正在启动…'
                    Set-Detail '已创建桌面与开始菜单快捷方式，任务栏固定视系统版本而定'
                    Start-Process (Join-Path $appDir 'Aurora.exe')
                    $script:failed = $true   # 停止状态机
                    $timer.Stop()
                    $form.Close()
                    return
                } else {
                    throw '运行时安装后未检测到 WindowsDesktop 8.0，请重启系统后重试'
                }
            }
        }
    } catch {
        $script:failed = $true
        $timer.Stop()
        Log ("FAILED: " + $_.Exception.Message)
        Set-Status ('安装失败：' + $_.Exception.Message)
        $status.ForeColor = [System.Drawing.ColorTranslator]::FromHtml('#C0392B')
        Set-Detail ('详细日志：' + $logPath)
    } finally {
        $script:busy = $false
    }
})

$form.Add_Shown({ $timer.Start() })
[void]$form.ShowDialog()
