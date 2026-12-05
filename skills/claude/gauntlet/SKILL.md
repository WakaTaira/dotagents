---
name: gauntlet
description: 設計書・作業依頼書の受け入れ条件（Given / When / Then）を、実装より先に走る実行可能な受け入れテストに変換するスキル。brief-me の設計書が承認されたとき、または既存の設計書・依頼書からユーザーが「受け入れテスト起こして」「gauntlet」と言ったときに発動する。
---

# gauntlet

設計書の受け入れ条件を、実装より先に書く受け入れテストへ変換するスキルである。仕様の正しさの担保をレビュアーの判断から機械的な関門へ移し、実装がこの関門を走り抜けたことをもって「仕様どおり」とする。

## 方式

Gherkin ランナー（cucumber 系）は使わない。Given / When / Then の構造だけを借り、プロジェクトの既存テストフレームワークで書く。step definition の維持コストを払わない。

- **配置**: `tests/acceptance/`（プロジェクトに既存のテスト配置規約があればそれに従う）
- **対応**: 受け入れ条件 1 項目 = テスト 1 本。テスト名とコメントに Given / When / Then を 1:1 で写し、設計書と突き合わせ可能に保つ
- **フレームワーク既定**（プロジェクトに既存があればそちらを優先）: Python = pytest / JS・TS = vitest（Bun のプロジェクトは bun test）/ Rust = cargo test / シェル・CLI = bats / ブラウザ E2E = @playwright/test（NixOS では nix 管理の PLAYWRIGHT_BROWSERS_PATH 前提）/ TUI = bats + tmux（send-keys / capture-pane）
- **書き手**: relay の郵便係（`relay-post`）の受入テスト作成役が書く。作成役は郵便係が「実装役と別ベンダーの中上位（Opus / Neon、使えなければ Fable / Carbon）」から機械的に選ぶ。統括者（このセッション）はテストコードを自分では書かない
  - 作成役が触ってよいのは配置先だけで、外を変えるとタスクが止まる
  - 実装前に通ってしまうテストは、郵便係が 1 回だけ書き直させる
  - 書き終えた時点のテストは保護ファイルとして固定され、実装役が書き換えると Critical の指摘になる

## 実行手順

### Step 1: 受け入れ条件を spec.md に移す

設計書の「受け入れ条件」節を読み、relay の spec.md に Given / When / Then の形で書き写す。節が無い設計書の場合は、完了条件から Given / When / Then を起こしてユーザーに提示し、承認を得てから進む。

### Step 2: task.json に acceptance を書く

relay スキルの Step 2 の task.json に `acceptance` を足す。

```json
"acceptance": { "dir": "tests/acceptance" }
```

- 実装まで続けて進めるなら上のまま。郵便係は受入テストを作ってから実装とレビューに進む
- ユーザーがテスト作成までで止めるよう明言していたら `"only": true` を付ける。郵便係はテストを作ったところで返す（`outcome` が `acceptance_only`）

### Step 3: 返ってきたテストを監査する

- `r0/acceptance-out.md` の対応表（受け入れ条件 → テスト）と MANUAL の一覧を読む。MANUAL の項目は妥当性を確認したうえで「手動確認」として設計書の完了条件へ差し戻す
- テストのコードを読み、条件を外側から検証しているか、人為的に通したり落としたりしていないか（skip / xfail / 常に失敗する assert）を確かめる
- result.md の記録に「受入テストが実装前から通っている」の警告があれば、そのテストが何も検証していない可能性がある。該当テストを確認し、必要ならユーザーに判断を仰ぐ
- `only: true` で止めた場合は、テストコマンドを自分でも 1 回回し、落ちることを確認する
