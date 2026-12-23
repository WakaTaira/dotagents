# relay 通知の Windows 側の常駐プロセス。受信箱を見張り、通知が届いたときだけ PowerShell を起動する。
#
# トーストの表示には WinRT と Windows PowerShell 5.1 が要るため、表示は relay-notify-toast.ps1 が行う。
# 待機中のメモリを減らすため、見張りは win-zsh で行う（PowerShell の常駐は約 60MB を使う）。
# 登録は register-relay-notify.ps1 が行う。

emulate -R zsh
zmodload zsh/zselect

toast=${0:A:h}/relay-notify-toast.ps1
inbox=${LOCALAPPDATA//\\//}/relay-notify/inbox
poll_cs=200          # 受信箱を見る間隔（1/100 秒）
retry_cs=6000        # 表示に失敗したときの待ち時間。PowerShell の起動を短い間隔で繰り返さない

mkdir -p $inbox

while true; do
  # 書き込み中の一時ファイル（*.tmp）は対象外とし、改名済みの *.json だけを見る
  pending=($inbox/*.json(N))
  wait_cs=$poll_cs
  if (( $#pending )); then
    powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $toast || wait_cs=$retry_cs
  fi
  zselect -t $wait_cs
done
