---
name: pc-power
description: >-
  Control the power state of the current machine (Linux native or native
  Windows; WSL is not supported). Supports sleep, hibernate, lock, shutdown,
  and restart. Use when the user asks, in any language, to put this machine
  to sleep, hibernate it, lock the screen, shut it down, or restart it
  (e.g. 「PC寝かせて」「電源切って」). When the argument's intent
  is ambiguous, ask for clarification instead of guessing — destructive
  actions (shutdown/restart) must never be triggered by inference alone.
origin: personal
---

# pc-power

実行中マシンの電源状態（スリープ・休止・ロック・シャットダウン・再起動）を切り替えるスキルである。**Linux native（Arch / NixOS）** と **Windows native** の 2 環境を対象とし、WSL は対象外とする（WSL interop 無効環境では Windows 側の実行ファイルを起動できないため）。

## 実行手順

### Step 1: 実行環境を判定する

コマンドを実行する前に必ず環境を特定する（迷ったら `uname` を実行して分岐する）。

| 判定条件 | 環境と対応 |
|---|---|
| `uname` が `Linux` かつ `[ -e /mnt/c/Windows ]` が真 | **WSL（非対応）**: 何も実行せず「WSL からは電源操作できないため、Windows 側で操作してほしい」と伝えて終了する |
| `uname` が `Linux` かつ `/mnt/c/Windows` が存在しない | **Linux native**（systemd 前提） |
| `$env:OS` が `Windows_NT`、`$IsWindows` が `True`、または `uname` がエラー | **Windows native**（PowerShell） |

### Step 2: 意図を解釈し、破壊的操作は事前確認する

ユーザーの引数または発話を以下の規則で 5 動作のいずれかに振り分ける。

- **引数なし**: `sleep` を既定とする
- **引数あり**: 自然言語の意図から Step 3 の表のいずれかに振り分ける（キーワードの完全一致は不要）
- **曖昧・該当なし**: 推測で実行せず、ユーザーへ確認する
- **比喩・疑問形・冗談**: 「スリープしたら困るよね？」のような発話には発火させない

**破壊的操作（`shutdown` / `restart`）の安全確認**:
進行中の作業を失わせる恐れがあるため、次のいずれかに該当する場合は**実行前に必ず確認を取る**。
- 直前までファイルを編集・コマンドを実行していた形跡がある
- 引数が短く曖昧（「切って」のみなど、アプリ終了か電源断か判別しづらい）
- 他のセッションやバックグラウンド処理が動いている可能性がある

### Step 3: コマンドを実行する

| 動作 | 発話例 | Linux native | Windows native | 補足 |
|---|---|---|---|---|
| **sleep** | スリープ / 寝かせる / suspend | `systemctl suspend` | `rundll32.exe powrprof.dll,SetSuspendState 0,1,0` | 引数省略時の既定 |
| **hibernate** | 休止 / hibernate | `systemctl hibernate` | `rundll32.exe powrprof.dll,SetSuspendState 1,1,0` | Linux はスワップ設定が前提（失敗時は `systemctl status systemd-hibernate.service` を確認） |
| **lock** | ロック / 画面ロック | `loginctl lock-session` | `rundll32.exe user32.dll,LockWorkStation` | Linux で効かない場合は `hyprlock &` 等のロッカーを直接起動する |
| **shutdown** | シャットダウン / 電源切る / 落とす | `systemctl poweroff` | `shutdown.exe /s /t 0` | **破壊的**: 即時電源断 |
| **restart** | 再起動 / リスタート / reboot | `systemctl reboot` | `shutdown.exe /r /t 0` | **破壊的**: 即時再起動 |

- **Linux native**: アクティブセッションでは polkit により許可されるため、通常 `sudo` は不要（NixOS でも同一コマンドで動作する）。
- **Windows native（PowerShell）**: `rundll32.exe` は外部実行ファイルのためそのまま引数ごと渡せるが、万一カンマが配列演算子として解釈されて動作しない場合は次を使う。
  ```powershell
  Start-Process rundll32.exe -ArgumentList 'powrprof.dll,SetSuspendState 0,1,0'
  ```
