---
name: relay
description: 設計合意済みタスクの実装フェーズを自走させるスキル。ユーザーが「進めて」「実装に入って」など合意済みの計画を実行に移す意図を示したとき、または明示的に /relay を呼んだときに発動する。
---

# relay

設計が固まったあとの実装フェーズを自走させるためのスキルである。

このスキルが発動した時点で、**設計や方針はメインセッションですでに合意済みである**ことを前提とする。発動前にどこまで設計を詰めたかはユーザーの裁量であり、このスキルはその合意内容を所与として実装に着手する。設計自体をここでやり直してはならない。

## 役割分担

- **メインセッション = 統括者**。タスク分解、仕様書（spec.md）と task.json の作成、異議の裁定、最終監査を担う。実装の細部には手を下さない
- **郵便係（`relay-post`）= 実装とレビューの往復**。実装役とレビュアーを Rex の対話ペインで起動し、手紙（ファイル）を運び、往復の判定をすべてコードで行う。LLM は使わない
  - レビュアーは郵便係が「実装役と別ベンダーの最上位」を機械的に選ぶ。統括者は選べないし、選ぼうとしてはならない
  - 指摘の引用の実在照合、テストの実行、受入テスト（保護ファイル）の改変検出、往復回数の上限はコードが担う。実装役の「直した」「通った」という申告は判定に使われない
- **サブエージェント = 往復の無い単発の仕事**。調査は relay-investigate スキル、判断を含まない機械的作業は relay-mechanic スキルに従わせる。専用のサブエージェントは作らず、素のサブエージェントに依頼文でスキルを指定する（下の対応表）

実装はすべて郵便係に通す。サブエージェントに実装させて統括者がレビューを手配する経路は使わない（経路が 2 系統になり、実装役の言い分がレビューに混ざるため）。

設計の正本は my-grateful-dayz の `ideas/relay/rex-relay-design.md` である。

## 道具の対応表

統括者は Claude Code でも Antigravity CLI（agy）でもよい。手順は共通で、使う道具だけが違う。

| やること | Claude Code | Antigravity CLI |
|---|---|---|
| 郵便係を起動して待つ | Bash ツールの `run_in_background` で起動し、完了の通知で再開する。ポーリングしない | `run_command` をバックグラウンドで起動し、完了を待つ |
| 調査を任せる | Agent ツールで Explore を起動する | `invoke_subagent` で `research` を起動する |
| 機械的作業を任せる | Agent ツールで general-purpose を `model: haiku` で起動する | `invoke_subagent` で `self` を起動する |
| 台帳 | TaskCreate / TaskUpdate | タスク一覧の artifact |
| 停止の通知 | Stop hook（dotagents の settings/claude） | Stop hook（`~/.gemini/config/hooks.json`） |

サブエージェントへの依頼文は、必ず次の 1 行で始める。続けて目的・対象・制約・完了条件を書く。

```
最初に relay-investigate スキル（Claude Code は ~/.claude/skills/relay-investigate/SKILL.md、agy は ~/.gemini/config/skills/relay-investigate/SKILL.md）を読み、その手順と報告の形式に従え。
```

機械的作業では `relay-investigate` を `relay-mechanic` に置き換える。

## 実行手順

以下の 5 ステップを順に実行する。ステップを飛ばさないこと。

### Step 1: タスク分解表を作る

何かを起動する前に、タスク分解表を作成してメッセージとして出力する。

| # | タスク | 依存 | 担当 | 完了条件 |
|---|---|---|---|---|
| 1 | （何をするか） | なし | 調査（relay-investigate） | （機械的に判定できる条件） |
| 2 | （何をするか） | #1 | 郵便係（実装役: opus） | （同上） |

- **担当**: 実装は「郵便係（実装役: モデル名）」、それ以外は「調査（relay-investigate）」か「機械的作業（relay-mechanic）」
- **完了条件**: 「テスト X が通る」「ファイル Y に関数 Z が存在する」など、機械的に検証できる形で書く。郵便係のタスクでは、この条件がそのまま task.json の `test` と spec.md の受入条件になる
- 対象ファイル集合が交わらない実装タスクは別タスクに切り出し、別々の worktree で並列に走らせる。同じファイル群に乗る変更や、順序依存のある変更は 1 タスクに束ねる

### Step 2: 郵便係のタスクを用意する

実装タスクごとに次の 3 つを用意する。

1. **worktree**: `git worktree add <path> -b relay/<task>` で作業用のブランチと worktree を切る。差分の起点は切った時点の HEAD になる
2. **spec.md**: 合意済み設計のうち、このタスクに要るものだけを書く。目的、変えてよい範囲（対象ファイル）、決定事項と禁止事項、受入条件。実装役は会話を見られないので、spec.md だけで作業できるように書く
3. **task.json**: spec.md と同じディレクトリに置く。置き場所は `~/.local/state/relay/specs/<repo>/<task>/` を既定とする

```json
{
  "name": "fix-calc",
  "worktree": "/abs/path/to/worktree",
  "spec": "spec.md",
  "implementer": "opus",
  "test": "bun test",
  "protectedPaths": ["tests/acceptance"],
  "maxRounds": 3
}
```

- 受け入れ条件があるタスクは `"acceptance": {"dir": "tests/acceptance"}` を足す（作り方は gauntlet スキル）。郵便係が実装と別ベンダーの作成役に先にテストを書かせ、保護ファイルにする
- `implementer` は難度で選ぶ。段は上から次のとおりで、同じ段の 2 つは同格として扱い、統括者自身と同じベンダーに偏らせない（どちらでもよいなら前回と違う方を選ぶ）。迷ったら 1 段上に倒す
  - 高難度（複数ファイル・並行処理・境界条件・複雑なデバッグ）: neon / opus
  - 標準（既存パターンに沿う実装）: sonnet / hydrogen
  - 定型（判断を含まない）: haiku
  - fable / carbon はユーザーが明示したときだけ使う（指定すればそのまま実装役になり、レビュアーは別ベンダーの carbon / fable が付く）。ユーザーがモデルを口頭で指定したら、それに従う
- `test` には完了条件を確かめるコマンドを書く（lint を含めてよい）。郵便係が worktree で `bash -lc` に渡して自分で回す
- `protectedPaths` には実装役に書き換えさせないファイル（受入テストなど）を worktree からの相対パスで書く
- `reviewer` 欄は作らない（郵便係がエラーにする）。`relay-post models` で実装役ごとのレビュアーを確認できる

### Step 3: 実行する

```sh
relay-post run <task.json>
```

- バックグラウンドで起動し、完了を待つ（道具は対応表）。ポーリングはしない
- 依存の無い実装タスクは、別々の worktree で同時に走らせてよい
- 郵便係は Rex に `relay·<repo>·<task>` セッションを立て、実装役とレビュアーのタブを開く。終わればセッションごと閉じる。ユーザーは iPhone などの Rex クライアントから覗ける
- 標準出力の最後の行が結果の JSON（`outcome` は agreed / max_rounds / failed）。終了コードは agreed なら 0
- 調査・機械的作業のサブエージェントは並列に起動してよい

### Step 4: 監査する

郵便係が返したら、要約ではなく原文を読む。

1. **result.md**: 未解決の指摘・異議・解消済みの指摘・記録（レビュアーの差し替えや捨てた指摘）を読む
2. **異議の裁定**: 実装役が `disputed` とした指摘を 1 件ずつ裁定する。レビュアーが正しければ spec.md に決定事項として書き足し、`maxRounds` を見直して `relay-post run` をやり直す（台帳が済んだ段階を飛ばす）。実装役が正しければ、却下の理由を完了報告に残す
3. **差分**: `final.diff` を読み、spec.md の範囲外の変更が無いかを確かめる
4. **完了条件の裏取り**: テストを統括者自身でも 1 回回す。郵便係の結果だけで済ませない
5. **failed**: `error-screen.txt` と result.md の記録から原因を切り分ける。同じタスクが 2 回 failed / max_rounds になったら、進め方自体を疑って止まる

監査が通ったら、worktree のブランチをユーザーの差分確認に回す（コミット・マージ・push はセッション環境の差分確認の手順に従う）。

**ユーザーの指摘での差し戻し**: DONE のあと、ユーザーの差分確認で指摘が出たら、統括者がその指摘（hunk のコメントでも会話でもよい）を findings.json にまとめ、`relay-post revise <task.json> <findings.json>` で差し戻す。ユーザーの言葉をそのまま渡さず、`{"file", "line", "quote", "problem", "severity"?}` の形（ファイル・行・その行の原文の引用・問題）に整えるのは統括者の役目。郵便係は元の実装役の会話を再開して直させ、レビュー 2 軸とテストを回して `run` と同じ形で返す。返ってきたら、この Step の監査をやり直す（結果の `rejected` が 0 でなければ、引用を直して出し直す）。差し戻しが中断した（failed）ときは `revise` を出し直さず `relay-post run <task.json>` で続きを再開する（未完了の差し戻しがあると `revise` はエラーになる）。新しい指摘は、その差し戻しが合意か max_rounds で終わってから次の `revise` で足す

### Step 5: 停止点で止める

次の局面では必ず止まってユーザーに戻す。

- タスク分解表のすべてのタスクが監査を通過したとき（完了報告）
- 合意済み設計の範囲を超える判断が必要になったとき（異議の裁定が設計判断になる場合を含む）
- 同一タスクが 2 回 failed / max_rounds になったとき
- 破壊的操作（削除、履歴改変、外部公開）が必要になったとき

**締め**: ユーザーがレビューを OK とした（「終わりでいい」「push していい」など明示したとき）に限り、統括者が `relay-post close <task.json>` で締める。それまでは締めない（締めると実装役の会話を再開できなくなり、`revise` も受け付けない）。worktree とブランチは close では消えないので、統括者とユーザーが扱う

## 自走の規律

relay は常に自走で進める（/goal との併用は任意）。ユーザーは走行中の成果を随時見ず、停止点で RELAY-STATUS の通知を受けて戻ってくる。以下は relay の実行中だけに適用し、relay が終わったあと（DONE を宣言したあと）の会話には適用しない。

### 台帳の永続化

Step 1 のタスク分解表を台帳（対応表）にも登録する。進行状態の正は台帳とする。郵便係の往復の状態は郵便係自身の台帳（ledger.sqlite）が持つ。

### 状態宣言

relay を実行している間は、各ターンの最終行に次の 1 行を出す。Step 5 の停止点に達したら、対応する DONE / BLOCKED を宣言して止まる（これが欠けると通知が飛ばない）。relay を終えたあと（DONE を宣言したあと）の応答や、relay と無関係な会話には付けない。

`RELAY-STATUS: RUNNING | DONE | BLOCKED(DESIGN | MANUAL-TEST | PERMISSION | STUCK)`

- **RUNNING**: 未完了タスクが残っており、続行できる
- **DONE**: 全タスクが監査を通過し、完了報告を出した
- **BLOCKED(DESIGN)**: 合意済み設計の範囲を超える判断が必要
- **BLOCKED(MANUAL-TEST)**: ユーザーの実機確認が必要
- **BLOCKED(PERMISSION)**: 権限確認で停止した
- **BLOCKED(STUCK)**: 同一タスクが 2 回 failed / max_rounds になった

本文中で宣言を引用するときは行頭に置かない（誤通知の原因になる）。DONE / BLOCKED の行は Stop hook（dotagents の `pub/hooks/relay-notify.js`。Claude Code と agy の両方に登録してある）が通知に使う。通知はデスクトップに加え、ntfy でスマホにも届く（`relay-post notify off` / `on` で全ホストまとめて止める・戻す）。ntfy.sh には通知文がそのまま渡るため、hook の定型文以上の情報を通知に載せない。

### 開始前チェック

走り出す前に、`relay-post`・`git worktree`・完了条件のコマンドが権限プロンプトなしで実行できるかを確かめ、未許可のものはまとめてユーザーに確認する。

### 推奨 /goal 条件（併用するとき）

```
/goal RELAY-STATUS: DONE または BLOCKED が宣言されている
```
