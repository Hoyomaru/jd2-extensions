<#
.SYNOPSIS
  リンクの受け口を入れる（-Remove で外す）。もう一度動かすと、新しいものに入れ替える。

.DESCRIPTION
  1. inbox.py・jd.py・page.html を -Dest へ写し、config.json を作る
  2. スタートアップにショートカットを置き、ログオンのたびに窓を出さずに動かす（今すぐにも動かす）
  3. tailscale serve で、自分の Tailscale の中の端末からだけ届くようにする（インターネットには出さない）

  管理者の権限は要らない。-LocalOnly を付けると 3 をしない（この PC の中からだけ使える）

.EXAMPLE
  pwsh -ExecutionPolicy Bypass -File tools\link-inbox\install.ps1 -Dest E:\Apps\link-inbox
.EXAMPLE
  pwsh -ExecutionPolicy Bypass -File tools\link-inbox\install.ps1 -Dest E:\Apps\link-inbox -Remove
#>
param(
  [string]$Dest = (Join-Path $env:LOCALAPPDATA 'link-inbox'),
  [int]$Port = 8750,
  [switch]$LocalOnly,
  [switch]$Remove
)
$ErrorActionPreference = 'Stop'

$Dest = [IO.Path]::GetFullPath($Dest)
$script = Join-Path $Dest 'inbox.py'
$shortcut = Join-Path ([Environment]::GetFolderPath('Startup')) 'リンクの受け口.lnk'
$target = "http://127.0.0.1:$Port"

function Find-Tailscale {
  $found = Get-Command tailscale -ErrorAction Ignore | Select-Object -First 1
  if ($found) { return $found.Source }
  $usual = Join-Path $env:ProgramFiles 'Tailscale\tailscale.exe'
  if (Test-Path -LiteralPath $usual) { return $usual }
  return $null
}

# tailscale の JSON を読む（空なら null）。tailscale は UTF-8 で書き出すので、読む間だけ合わせる。
# 日本語の Windows の初期値（Shift_JIS）で読むと、表示名が日本語のときに JSON が壊れる
function Read-TailscaleJson([string]$tailscale, [string[]]$arguments) {
  $before = [Console]::OutputEncoding
  try {
    [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
    $json = & $tailscale @arguments 2>$null | Out-String
  } finally {
    [Console]::OutputEncoding = $before
  }
  if (-not $json.Trim()) { return $null }
  return $json | ConvertFrom-Json
}

# このポートを今 serve している先（無ければ null）
function Get-ServeTarget([string]$tailscale) {
  $web = (Read-TailscaleJson $tailscale @('serve', 'status', '--json')).Web
  if (-not $web) { return $null }
  $site = $web.PSObject.Properties | Where-Object { $_.Name -like "*:$Port" } | Select-Object -First 1
  if (-not $site) { return $null }
  return $site.Value.Handlers.'/'.Proxy
}

function Stop-Inbox {
  Get-CimInstance Win32_Process -Filter "Name='pythonw.exe'" |
    Where-Object { $_.CommandLine -and $_.CommandLine.Contains($script) } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
}

$tailscale = Find-Tailscale

if ($Remove) {
  if ($tailscale -and (Get-ServeTarget $tailscale) -eq $target) { & $tailscale serve "--http=$Port" off }
  Stop-Inbox
  if (Test-Path -LiteralPath $shortcut) { Remove-Item -LiteralPath $shortcut }
  Write-Output "受け口を外しました。待っていたリンクの記録は $Dest に残っています（要らなければフォルダごと消してください）。"
  return
}

# Microsoft Store の入口（WindowsApps）は、中身が無くても見つかるので除く
$pythonw = Get-Command pythonw -All -ErrorAction Ignore | Where-Object { $_.Source -notlike '*\WindowsApps\*' } | Select-Object -First 1
if (-not $pythonw) { throw 'Python が見つかりません。python.org の Python 3.10 以上を入れてください' }

$config = [ordered]@{ port = $Port; hosts = @(); login = '' }
if (-not $LocalOnly) {
  if (-not $tailscale) { throw 'Tailscale が見つかりません。入れてから、もう一度動かしてください（この PC の中だけで使うなら -LocalOnly）' }
  $status = Read-TailscaleJson $tailscale @('status', '--json')
  if ($status.BackendState -ne 'Running') { throw 'Tailscale がつながっていません。つないでから、もう一度動かしてください' }
  $used = Get-ServeTarget $tailscale
  if ($used -and $used -ne $target) { throw "ポート $Port は、もう別のもの（$used）に使っています。-Port で別の番号にしてください" }
  # serve は IP アドレスでは応えない。短い名前は端末によって引けないので、案内するのは長い名前だけにする
  $name = $status.Self.DNSName.TrimEnd('.')
  $config.hosts = @($name, $name.Split('.')[0])
  $config.login = $status.User."$($status.Self.UserID)".LoginName
  if (-not $config.login) { throw 'Tailscale のアカウントを読めませんでした' }
}

New-Item -ItemType Directory -Force $Dest | Out-Null
Stop-Inbox
foreach ($file in 'inbox.py', 'jd.py', 'page.html') { Copy-Item -LiteralPath (Join-Path $PSScriptRoot $file) -Destination $Dest -Force }
[IO.File]::WriteAllText((Join-Path $Dest 'config.json'), ($config | ConvertTo-Json))

$link = (New-Object -ComObject WScript.Shell).CreateShortcut($shortcut)
$link.TargetPath = $pythonw.Source
$link.Arguments = "`"$script`""
$link.WorkingDirectory = $Dest
$link.Description = 'iPhone などから送ったリンクをためて拡張機能に渡し、JD2 の様子を見て動かす'
$link.Save()
Start-Process -FilePath $pythonw.Source -ArgumentList "`"$script`"" -WorkingDirectory $Dest

$ready = $false
for ($i = 0; $i -lt 20 -and -not $ready; $i++) {
  Start-Sleep -Milliseconds 250
  try { $ready = (Invoke-RestMethod "$target/ping" -Headers @{ 'X-Link-Inbox' = '1' } -TimeoutSec 2).ok } catch { $ready = $false }
}
if (-not $ready) { throw "受け口が動きません。理由は $(Join-Path $Dest 'error.log') を見てください" }

Write-Output "受け口が動きました。拡張機能の設定の「受け口の接続先」に入れる：$target"
if (-not $LocalOnly) {
  & $tailscale serve --bg "--http=$Port" $target | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'tailscale serve を設定できませんでした（受け口は、この PC の中では動いています）' }
  Write-Output "iPhone で開く：http://$($name):$Port/"
}
