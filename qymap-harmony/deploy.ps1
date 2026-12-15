# 一键部署已签名 HAP 到连接的鸿蒙真机或模拟器
param(
  [string]$Target = '',
  [switch]$Launch
)
$ErrorActionPreference = 'Stop'
$hdc = 'D:\Program Files\Huawei\DevEco Studio\sdk\default\openharmony\toolchains\hdc.exe'
$hap = Join-Path $PSScriptRoot 'entry\build\default\outputs\default\entry-default-signed.hap'
$bundle = 'com.qingyuan.communitymap'

if (-not (Test-Path -LiteralPath $hap)) { throw "未找到签名包：$hap" }
& $hdc start | Out-Null
$targets = @(& $hdc list targets | Where-Object { $_ -and $_ -notmatch 'Empty' })
if ($targets.Count -eq 0) { throw '未检测到已连接的鸿蒙设备' }
if ($Target -eq '') { $Target = $targets[0].Trim() }

& $hdc -t $Target shell 'rm -f /data/local/tmp/*.hap' | Out-Null
$install = & $hdc -t $Target install -r $hap 2>&1
$install | ForEach-Object { $_.ToString() }
if ($LASTEXITCODE -ne 0 -or ($install -join "`n") -notmatch 'successfully') {
  throw "安装失败：$($install -join ' ')"
}

if ($Launch) {
  & $hdc -t $Target shell "aa force-stop $bundle" | Out-Null
  & $hdc -t $Target shell "aa start -a EntryAbility -b $bundle -m entry"
}
