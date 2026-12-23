# relay 郵便係

実装役とレビュアーの往復を、Rex の対話ペイン越しに回すランナー（TypeScript + Bun）。郵便係自身は LLM を使わず、各エージェントには境界・時間予算・出力形式だけを手紙（`*-in.md`）で渡し、完了や異常の判定（往復回数・引用の実在・テスト結果・保護ファイルの改変・詰まり申告）をすべてコードで行う。

```sh
bun relay/src/main.ts run <task.json>                     # 往復を回し、結果 JSON を出力する
bun relay/src/main.ts revise <task.json> <findings.json>  # ユーザーの指摘で差し戻す
bun relay/src/main.ts stop <task.json>                    # 実行中の本体を止める
bun relay/src/main.ts close <task.json>                   # タスクを締める
bun relay/src/main.ts models                              # 実装役ごとのレビュアー・受入テスト作成役の優先順を表示する
bun relay/src/main.ts notify <setup|on|off|status|test>   # スマホ通知（ntfy）の設定と一括切替
```

## タスク定義（`task.json`）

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

- **パスの解決と起点**: 相対パスは `task.json` の場所から解決する。`base` を省略すると初回実行時の `HEAD` が差分の起点として台帳に固定される
- **レビュアーの自動選定**: `reviewer` 欄は指定できない。実装役と別ベンダーのモデルを郵便係が機械的に選ぶ（Claude 側は Fable → Opus、Gemini 側は既定で Neon → Carbon。利用制限等で失敗したときは候補順にフォールバックし、台帳に記録する。別ベンダーの候補が尽きると受入テスト作成・レビューともに停止する）
- **重い項目**: `"heavy": true` を添えると、Gemini 側のレビュアーを Carbon → Neon の順で選ぶ。仕様書だけでは不安な項目や設計が重い項目に限って統括者が付ける（Carbon の週間枠を守るため、既定は Neon）
- **受入テストの先行作成**: `"acceptance": { "dir": "tests/acceptance" }` を添えると、実装前に別ベンダーの作成役（Opus / Neon、予備に Fable / Carbon）がテストを書き、保護ファイルに固定する。`"only": true` を添えるとテスト作成時点で止める
- **手紙の予算提示**: 各手紙にはステップの制限時間（実装・修正・受入テストは 60 分、レビューは 30 分）を載せ、修正の手紙にはバッチ内の現在ラウンドと上限（`round N of M`）を添える
- **状態と会話の保持**: 郵便受けと台帳（`ledger.sqlite`）は `~/.local/state/relay/<repo>/` に置かれ、人間・統括者向けの結果は `<task>/result.md` に出力される。Rex には `relay·<repo>·<task>` セッションを立てて終了時に閉じる。実装役の会話 ID は台帳に保存し、`run` の再開や `revise` では同じ会話を引き継ぐ（再開不能時は新規会話へ落とし記録に残す）。レビュアーと受入テスト作成役は毎回新規会話で起動する

## 実行の仕組み（systemd ユニット）

`run` と `revise` は、往復を回す本体を systemd のユーザーユニット（`relay-<repo>-<task>-<ハッシュ>.service`）として起動し、呼び出したコマンドは完了を待って結果を返すだけにする。呼び出し側が途中で消えても本体は続く。

- **合流**: 同じタスクの実行中に `run` を呼ぶと、二重に起動せず待ち受けに合流する。実行中の `revise` と `close` は終了コード `1` で拒否する
- **結果の受け取り**: 待つ側がいない間に終わった結果は、次の `run` が一度だけそのまま返す（往復は進めない）。その次の `run` からは下表のとおりに動く
- **停止**: 呼び出し側を止めても本体は止まらない。止めるときは `stop` を使う。本体と Rex セッションを止めて `failed` として記録し、次の `run` で続きから再開できる
- **記録**: 進捗と結果は `<task>/runs/<実行 ID>/` の `run.log` と `output.json` に残る。最新の実行は `<task>/runs/latest` が指す
- **環境変数**: 本体に引き継ぐのは `PATH`・`LANG`・`LC_ALL`・`TZ`・`XDG_CONFIG_HOME`・`XDG_STATE_HOME` だけで、残りはユーザーマネージャーの環境になる。`test` のコマンドがほかの変数を要するときは、コマンドの中で設定する
- **systemd が無い環境**: 従来どおり前面で実行する（`RELAY_FOREGROUND=1` で強制できる）。この場合、呼び出し側が消えると本体も止まり、合流と `stop` は使えない
- **ログアウト**: ログアウト後も動かし続けるには、ユーザーの linger を有効にしておく

## 許可画面への対処

エージェントが許可画面で止まらないよう、三段で備える。郵便係が代わりに許可することはない。

1. **手紙での指示**: `.git` をファイルとして開かず `git -C <worktree>` を使い、拒否や失敗があればそれ抜きで続けるよう書く
2. **自動拒否（agy）**: agy は `auto` でも、ワークスペース直下の `.git`・`.env`・`.vscode` などの読み取りに確認を出す。郵便係は `PreToolUse` hook（`src/agy-guard.ts`）を郵便受けの `.agents/hooks.json` に置き、画面を出さずに拒否して代替手段をモデルに返す。hook は郵便係が起動したセッションだけで働き、許可を返すことはない。`.git` は場所を問わず拒否する
3. **検知**: 許可・質問・認証の画面が出ると、Claude Code と agy は Rex に `blocked` を通知する。これが 10 秒続いたら制限時間を待たずに打ち切る。レビュアーと受入テスト作成役は次の候補へ落とし（画面は `<task>/fallback-screen-<役>-<モデル>.txt`）、実装役は `failed` にする（画面は `<task>/error-screen.txt`）

### agy のサンドボックス

agy のサンドボックスは、作業フォルダの外を必要最小限しか見せない。そのままでは NixOS で起動できず、リンクされた worktree では git も動かないため、サンドボックスの外での実行に頼ることになる。郵便係は次の読み取りだけを `--settings` で許可する（`src/agy-sandbox.ts`）。許可はそのセッション限りで、書き込みは含まない。

- `/nix/store` と `/run/current-system`: NixOS のときだけ
- 元リポジトリの `.git`: worktree がリンクされたもののときだけ。サンドボックス内の git のためのもので、ファイルとして開くことは上の自動拒否が止める

## 実行結果と再開（`outcome` と終了コード）

`run` と `revise` は標準出力の最終行に `{ outcome, rounds, resultPath, diffPath, rejected? }` の JSON を出す。

| `outcome` | 終了コード | 意味 | 同じタスクに再び `run` したとき |
|---|---|---|---|
| `agreed` | `0` | ブロッキング指摘（`critical` / `major`）0 件かつテスト通過で合意 | 完了済み段階を飛ばし、`agreed` を返す |
| `acceptance_only` | `0` | 受入テスト作成まで完了（`acceptance.only: true`） | 完了済み段階を飛ばし、`acceptance_only` を返す |
| `blocked` | `2` | 実装役が仕様矛盾や環境不備で `BLOCKED: <理由>` を出力し打ち切り（理由は台帳と `result.md` に記録） | 何もせず同じ `blocked` を返す。`spec.md` や環境を直したあとは `revise` か新しいタスクで進める |
| `max_rounds` | `2` | 上限ラウンドに達しても未合意 | 追加では回さず `max_rounds` を返す。`maxRounds` を増やしてから `run` すれば新しい上限まで回す |
| `failed` | `2` | エージェントの応答異常・境界違反、または `revise` の引用全件不一致で中断 | 完了済み段階を飛ばして続きから再開する |

- 引数不正や受け付けられない操作（締めたタスクへの `revise`、未完了バッチがある状態での二重 `revise` など）は終了コード `1` で止まる
- `close` 済みのタスクに `run` した場合は何もせず終了コード `0` で返る

## 差し戻しと締め（`revise` / `close`）

### 差し戻し（`revise`）

ユーザーの差分確認で出た指摘（または `blocked` 解消後の修正指示）を `findings.json` にまとめて差し戻す。

```json
[
  {
    "file": "src/calc.ts",
    "line": 12,
    "quote": "return a - b;",
    "problem": "加算すべき箇所が減算になっている",
    "severity": "major"
  }
]
```

- **入力検証と引用照合**: `severity` は `critical` / `major` / `minor`（省略時は `major`）。スキーマ違反があればエラー（終了コード `1`）にする。引用（`quote`）は過去に出した指摘でも毎回 `line` の前後 5 行と照合し、見つからない指摘は捨てて結果 JSON の `rejected` に件数を入れる（全件捨てた場合は何もせず `failed`）
- **バッチ単位の往復管理**: 通った指摘は軸 `user` として台帳に入り（解消判定は `spec` 軸のレビュアーが担う）、最後のラウンドの次から「修正 → 2 軸レビュー → テスト」を `maxRounds` 回まで回す。1 回の `revise` で始まる往復をバッチと呼び、結果の `rounds` と修正手紙の `round N of M` はバッチの起点から数える（`blocked` 状態だったタスクは新バッチ開始時に解除される）
- **中断時の再開**: バッチが `agreed` / `max_rounds` / `blocked` で終わる前に中断（`failed`）したときは、`revise` を出し直さず `run` で続きを再開する（未完了バッチへの `revise` は終了コード `1` で拒否する）

### 締め（`close`）

ユーザーがレビューを承認したら `close` で締める。台帳に締めた時刻を記録して実装役の会話 ID を破棄し、残っている Rex セッションがあれば閉じる。worktree とブランチは削除しない。

## 通知

統括者（Claude Code / agy のメインセッション）が応答の最終行に `RELAY-STATUS: DONE` または `RELAY-STATUS: BLOCKED(...)` を出力すると、Stop hook（`hooks/relay-notify.js`）が通知を送る。

- **デスクトップ**: Windows はトースト、Linux は `notify-send`。WSL は Windows 側の受信箱へ渡し、`hooks/relay-notify-watcher.zsh`（win-zsh で常駐）が見つけて `hooks/relay-notify-toast.ps1` でトーストに変換する（初回のみ Windows 側で `hooks/register-relay-notify.ps1` を実行）
- **スマホ**: `ntfy` に送る。T3 Code のスレッド上で動いていれば、タップで該当スレッドを開くリンクを添える

### Stop hook の登録

- **Claude Code**: `settings.json` の `hooks.Stop` に `node <この repo>/hooks/relay-notify.js` を登録する
- **agy**: `~/.gemini/config/hooks.json` に `{"relay-notify": {"Stop": [{"type": "command", "command": "node <この repo>/hooks/relay-notify.js"}]}}` を書く。T3 Code 内の agy は専用の設定フォルダ（`~/.t3/userdata/providers/antigravity/<ハッシュ>/config`）を読むため、そこにも同じ `hooks.json` を置く（`dotagents sync` は自動で両方へ配置する）

### スマホ通知の準備と切り替え

```sh
bun relay/src/main.ts notify setup   # トピックを作成してファイルに保存する（トピック名は画面に出さない）
bun relay/src/main.ts notify test    # 試験通知を送る（スイッチを無視する）
bun relay/src/main.ts notify off     # 全ホスト一括で止める（on で再開。off は最長 12 時間で自然に戻る）
bun relay/src/main.ts notify status  # 現在の状態を表示する
```

- トピックの保存先は既定で `~/.config/secrets/relay-ntfy-topic`（`RELAY_NTFY_TOPIC_FILE` で変更可）。ファイルが無いホストからは送信しない
- サーバーは既定で `https://ntfy.sh`（`RELAY_NTFY_SERVER` で自前サーバーに変更可）
- ON / OFF の状態は `<トピック>-switch` の最新メッセージで共有する。iPhone のショートカットから切り替える場合は、`<サーバー>/<トピック>-switch/raw?poll=1&since=latest` で現在値を取り、`<サーバー>/<トピック>-switch/publish?message=off`（または `on`）へ送る
- **`ntfy.sh` には通知文が平文で渡る。** 通知文は定型文とプロジェクト名のみに固定してあり、秘密や詳細情報は載せない
