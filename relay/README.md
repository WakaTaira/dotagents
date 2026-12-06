# relay 郵便係

実装役とレビュアーの往復を、Rex の対話ペイン越しに回す。LLM は使わず、判定（往復回数・引用の実在・テスト結果・保護ファイルの改変）はすべてコードで行う。

```sh
bun relay/src/main.ts run <task.json>   # 往復を回し、結果を JSON で出す（合意なら終了コード 0）
bun relay/src/main.ts revise <task.json> <findings.json>   # ユーザーの指摘で差し戻す（下記）
bun relay/src/main.ts close <task.json> # タスクを締める（下記）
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
- 実装役の会話 ID は台帳に残し、`run` の再実行や `revise` では同じ会話を再開する（Claude は `--session-id` / `--resume`、agy は会話記録から ID を探して `--conversation`）。再開できなければ新しい会話で起動し、記録に残す。レビュアーと受入テスト作成役は毎回新しい会話

## 差し戻しと締め

ユーザーの差分確認で指摘が出たら、統括者が findings.json にまとめて差し戻す。

```json
[
  {"file": "src/calc.ts", "line": 12, "quote": "return a - b;", "problem": "足し算のはずが引き算になっている", "severity": "major"}
]
```

- `severity` は critical / major / minor（省略時は major）。形が合わない要素があればエラーで止まる
- 引用（`quote`）が `line` の前後 5 行に見つからない指摘は捨て、結果の JSON の `rejected` に件数を入れる。全件捨てたら何もせず `failed`
- 通った指摘は軸 `user` として台帳に入り、台帳の最後のラウンドの次から「修正 → レビュー 2 軸 → テスト」を `maxRounds` 回まで回す。ユーザーの指摘の解消は spec 軸のレビュアーが判定する
- 1 回の `revise` で始まる往復をバッチと呼び、その最初のラウンドを台帳に残す。上限と結果の `rounds` はこの起点から数え、中断から再開しても変わらない
- バッチが合意か上限で終わる前（中断を含む）に `revise` するとエラー（終了コード 1）。続きは `run` で再開する（済んだ段階は飛ばす）。新しい指摘はバッチが終わってから次の `revise` で足す
- 上限で終わったバッチに `run` しても追加では回さず `max_rounds` を返す。`maxRounds` を増やしてから `run` すれば、新しい上限まで回す
- 引用は、過去に出した指摘と同じでも毎回照合する
- 結果の形と終了コードは `run` と同じ

ユーザーがレビューを OK としたら `close` で締める。台帳に締めた時刻を入れて会話 ID を捨て、Rex のセッションが残っていれば閉じる。worktree とブランチは消さない。締めたタスクに `run` しても何もせず終了コード 0、`revise` はエラーになる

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
