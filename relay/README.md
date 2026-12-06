# relay 郵便係

実装役とレビュアーの往復を、Rex の対話ペイン越しに回す。LLM は使わず、判定（往復回数・引用の実在・テスト結果・保護ファイルの改変）はすべてコードで行う。

```sh
bun relay/src/main.ts run <task.json>   # 往復を回し、結果を JSON で出す（合意なら終了コード 0）
bun relay/src/main.ts models            # 実装役ごとのレビュアーの対応
bun relay/src/main.ts notify <setup|on|off|status|test>   # スマホ通知（下記）
```

task.json:

```json
{
  "name": "fix-calc",
  "worktree": "../repo",
  "spec": "spec.md",
  "implementer": "opus",
  "test": "bun test",
  "protectedPaths": ["calc.test.ts"],
  "maxRounds": 3
}
```

- `"acceptance": {"dir": "tests/acceptance"}` を足すと、実装の前に受入テスト作成役（別ベンダーの Opus / Neon）がテストを書き、保護ファイルにする。`"only": true` ならテストを作ったところで止める
- 相対パスは task.json の場所から解決する。`base` を省くと初回実行時の HEAD が差分の起点になる
- レビュアーは指定できない。実装役と別ベンダーの最上位を郵便係が選ぶ
- 郵便受けと台帳は `~/.local/state/relay/<repo>/` に置く。結果は `<task>/result.md`
- Rex にはタスクごとに `relay·<repo>·<task>` セッションを立て、終わったら閉じる

## 通知

統括者（Claude Code / agy のメインセッション）が応答の最終行に `RELAY-STATUS: DONE` か `RELAY-STATUS: BLOCKED(...)` を出すと、Stop hook（`hooks/relay-notify.js`）が通知する。

- デスクトップ: Windows はトースト、Linux は notify-send。WSL は Windows 側の受信箱へ渡し、`hooks/relay-notify-watcher.ps1` がトーストにする（登録は `hooks/register-relay-notify.ps1` を Windows で 1 回実行）
- スマホ: ntfy に送る。T3 Code のスレッドで動いていれば、タップでそのスレッドを開くリンクを付ける

hook の登録:

- Claude Code: settings.json の `hooks.Stop` に `node <この repo>/hooks/relay-notify.js` を登録する
- agy: `~/.gemini/config/hooks.json` に `{"relay-notify": {"Stop": [{"type": "command", "command": "node <この repo>/hooks/relay-notify.js"}]}}` を書く。T3 Code の中の agy は専用の設定フォルダ（`~/.t3/userdata/providers/antigravity/<ハッシュ>/config`）を使うので、そこにも同じ hooks.json を置く（dotagents sync は自動で張る）

スマホ通知の準備と切り替え:

```sh
bun relay/src/main.ts notify setup    # トピックを作ってファイルに保存する（トピック名は表示しない）
bun relay/src/main.ts notify test     # 試験の通知を送る
bun relay/src/main.ts notify off      # 全ホストでまとめて止める（on で戻す。off は最長 12 時間で自然に戻る）
bun relay/src/main.ts notify status
```

- トピックのファイルは既定で `~/.config/secrets/relay-ntfy-topic`。`RELAY_NTFY_TOPIC_FILE` で変えられる。ファイルが無いホストからはスマホへ送らない
- サーバーは既定で `https://ntfy.sh`。`RELAY_NTFY_SERVER` で自前の ntfy に変えられる
- ON / OFF は「<トピック>-switch」の最新メッセージで持つ。iPhone のショートカットから切り替えるなら、`<サーバー>/<トピック>-switch/raw?poll=1&since=latest` で今の値を読み、`<サーバー>/<トピック>-switch/publish?message=off`（または on）で切り替える
- **ntfy.sh には通知文がそのまま渡る。** 通知文は定型の文言とプロジェクト名だけにしてある。秘密や詳しい情報を載せない
