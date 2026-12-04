# DEPRECATED / 已废弃：仅作为历史实现归档，不再用于构建或发布。
# 当前 Windows 正式安装器仅使用 Inno Setup（installer/Aurora.iss）。
# Build Aurora-Setup.exe:
# 1) convert logo png to .ico, inject logo + embedded app zip into template
# 2) compile with ps2exe (no console, require admin, custom icon)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path

# --- logo.png -> aurora.ico (256x256 PNG-in-ICO, Vista+ compatible) ---
Add-Type -AssemblyName System.Drawing
$pngPath = Join-Path $root 'assets\aurora-logo.png'
$icoPath = Join-Path $PSScriptRoot 'aurora.ico'
$img = [System.Drawing.Image]::FromFile($pngPath)
$bmp = New-Object System.Drawing.Bitmap($img, 256, 256)
$img.Dispose()
$tmpPng = Join-Path $env:TEMP 'aurora-256.png'
$bmp.Save($tmpPng, [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()
$pngBytes = [IO.File]::ReadAllBytes($tmpPng)
$ms = New-Object IO.MemoryStream
$bw = New-Object IO.BinaryWriter($ms)
$bw.Write([UInt16]0); $bw.Write([UInt16]1); $bw.Write([UInt16]1)   # header: reserved / type=icon / count=1
$bw.Write([Byte]0); $bw.Write([Byte]0); $bw.Write([Byte]0); $bw.Write([Byte]0)  # 256x256, no palette
$bw.Write([UInt16]1); $bw.Write([UInt16]32)                        # planes, bpp
$bw.Write([UInt32]$pngBytes.Length); $bw.Write([UInt32]22)         # size, offset
$bw.Write($pngBytes)
$bw.Flush()
[IO.File]::WriteAllBytes($icoPath, $ms.ToArray())
$ms.Dispose()
Write-Output "ico built: $((Get-Item $icoPath).Length) bytes"

# --- inject ---
$tpl = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'Aurora-Setup.template.ps1'), [Text.UTF8Encoding]::new($false))
$logo = [Convert]::ToBase64String([IO.File]::ReadAllBytes($pngPath))
$zip  = [Convert]::ToBase64String([IO.File]::ReadAllBytes((Join-Path $root 'dist\Aurora-Windows-x64-portable.zip')))

$out = Join-Path $PSScriptRoot 'Aurora-Setup.ps1'
[IO.File]::WriteAllText($out, ($tpl.Replace('__LOGO_B64__', $logo)).Replace('__APP_B64__', $zip), [Text.UTF8Encoding]::new($true))
Write-Output ("injected: setup ps1 size {0:N1} MB" -f ((Get-Item $out).Length / 1MB))

# --- compile ---
if (-not (Get-Module -ListAvailable ps2exe)) {
    Install-Module ps2exe -Scope CurrentUser -Force
}
Import-Module ps2exe
$exe = Join-Path $root 'dist\Aurora-Setup.exe'
Invoke-ps2exe -inputFile $out -outputFile $exe -noConsole -requireAdmin -iconFile $icoPath `
    -title 'Aurora Setup' -version '1.0.0.0' -description 'Aurora Browser Setup'
Write-Output ("built: {0} ({1:N2} MB)" -f $exe, ((Get-Item $exe).Length / 1MB))
