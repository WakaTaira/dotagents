# relay 郵便係

実装役とレビュアーの往復を、Rex の対話ペイン越しに回す。LLM は使わず、判定（往復回数・引用の実在・テスト結果・保護ファイルの改変）はすべてコードで行う。

```sh
bun relay/src/main.ts run <task.json>   # 往復を回し、結果を JSON で出す（合意なら終了コード 0）
bun relay/src/main.ts models            # 実装役ごとのレビュアーの対応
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
