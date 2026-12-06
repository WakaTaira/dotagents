# relay 通知の Windows 側受信プロセス。
#
# WSL は interop を無効化しているため、WSL 上の relay-notify.js は powershell.exe を起動できない。
# 代わりに %LOCALAPPDATA%\relay-notify\inbox へ通知ファイル（{ title, body } の JSON）を置くので、
# 本スクリプトがそれを拾って WinRT トーストを表示し、ファイルを削除する。
# 登録は register-relay-notify.ps1 が行う（ログオン時に対話セッションで起動するタスク）。
#
# WinRT 型の読み込みは Windows PowerShell 5.1 を前提とする（PowerShell 7 では読み込めない）。

$ErrorActionPreference = 'Stop'

$inbox = Join-Path $env:LOCALAPPDATA 'relay-notify\inbox'
# Windows 側に登録済みの PowerShell の AppUserModelID。独自 ID は未登録だとトーストが表示されない。
$appId = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe'
# 想定外に大きいファイルは通知内容として扱わない。
$maxBytes = 4096
$pollSeconds = 2

# 多重起動を防ぐ。既に動いていれば何もせず終える。
$created = $false
$mutex = New-Object System.Threading.Mutex($true, 'Local\relay-notify-watcher', [ref]$created)
if (-not $created) { exit 0 }

[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null

# トーストを表示する。文字列は XML エスケープしてから埋め込む。
function Show-Toast([string]$title, [string]$body) {
    $t = [System.Security.SecurityElement]::Escape($title)
    $b = [System.Security.SecurityElement]::Escape($body)
    $doc = New-Object Windows.Data.Xml.Dom.XmlDocument
    $doc.LoadXml("<toast><visual><binding template='ToastGeneric'><text>$t</text><text>$b</text></binding></visual><audio src='ms-winsoundevent:Notification.Default'/></toast>")
    [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($appId).Show([Windows.UI.Notifications.ToastNotification]::new($doc))
}

# 通知ファイル 1 件を処理する。内容の成否に関わらずファイルは削除する（同じ通知の再表示を防ぐ）。
function Invoke-Notification([System.IO.FileInfo]$file) {
    try {
        if ($file.Length -gt $maxBytes) { return }
        $msg = Get-Content -LiteralPath $file.FullName -Raw -Encoding UTF8 | ConvertFrom-Json
        Show-Toast ([string]$msg.title) ([string]$msg.body)
    } catch {
        # 壊れたファイル・トースト失敗は無視する（通知の失敗で watcher を止めない）。
    } finally {
        Remove-Item -LiteralPath $file.FullName -Force -ErrorAction SilentlyContinue
    }
}

New-Item -ItemType Directory -Force -Path $inbox | Out-Null

while ($true) {
    # 書き込み中の一時ファイル（*.tmp）は対象外とし、改名済みの *.json のみ拾う。
    Get-ChildItem -LiteralPath $inbox -Filter '*.json' -File -ErrorAction SilentlyContinue |
        Sort-Object -Property Name |
        ForEach-Object { Invoke-Notification $_ }
    Start-Sleep -Seconds $pollSeconds
}
