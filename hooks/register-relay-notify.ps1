# relay-notify-watcher.zsh をログオン時に起動するタスクとして登録する（Windows 側で 1 回だけ実行する）。
#
# 使い方（通常の PowerShell。管理者権限は不要）:
#   powershell -ExecutionPolicy Bypass -File $HOME\.config\dotagents\pub\hooks\register-relay-notify.ps1
#   解除するときは -Unregister を付ける。
#
# 前提: win-zsh 5.9.3-windows.2 以降（scoop install win-zsh）と Windows 11 24H2 以降（--headless に必要）。
# タスクは対話ログオン・最小権限で動かす（トーストは対話セッションでしか表示されないため）。

param([switch]$Unregister)

$ErrorActionPreference = 'Stop'

$taskName = 'relay-notify-watcher'
$watcher = Join-Path $PSScriptRoot 'relay-notify-watcher.zsh'
# shims の zsh.exe は経由するとウィンドウが出るため、本体を直接指定する。
$zsh = Join-Path $env:USERPROFILE 'scoop\apps\win-zsh\current\bin\zsh.exe'
$inbox = Join-Path $env:LOCALAPPDATA 'relay-notify\inbox'

if ($Unregister) {
    Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
    Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue
    # 受信箱は WSL 側が「導入済み」と判断する印のため、解除時に削除する。
    Remove-Item -LiteralPath (Split-Path $inbox) -Recurse -Force -ErrorAction SilentlyContinue
    Write-Host "解除しました: $taskName"
    return
}

New-Item -ItemType Directory -Force -Path $inbox | Out-Null

if (-not (Test-Path -LiteralPath $zsh)) { throw "win-zsh がありません: $zsh" }
$action = New-ScheduledTaskAction -Execute $zsh -Argument "--headless -f `"$watcher`""
$atLogOn = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
# watcher はコンソールの終了等で落ちることがある（0xC000013A で終了した実例あり）。
# 5 分ごとに起動を試みる繰り返しトリガーを併置し、落ちても次のログオンを待たずに復帰させる。
# 稼働中は MultipleInstances IgnoreNew により多重起動しない。
$watchdog = New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 5)
$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Limited
# 常駐プロセスのため実行時間の上限を外し、バッテリー駆動でも止めない。
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew

Register-ScheduledTask -TaskName $taskName -Action $action -Trigger @($atLogOn, $watchdog) `
    -Principal $principal -Settings $settings -Force | Out-Null
Start-ScheduledTask -TaskName $taskName

Write-Host "登録して起動しました: $taskName"
Write-Host "受信箱: $inbox"
