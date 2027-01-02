# dotagents

WakaTaira の Claude Code / Codex / Antigravity CLI（agy）資産（公開分）。skills / rules / agents / hooks / relay / statusline / keybindings を単一リポジトリで管理する。

Shared Claude Code, Codex and Antigravity CLI assets: skills, rules, agents, hooks, the relay runner, a Rust statusline, and keybindings.

## 受入テストから進める開発

`/gauntlet` は会話で合意した内容から始まり、実装前の受入テストと、テスト・実装の別ベンダーレビューを扱う。明示して呼ぶほか、難度や回帰の影響が大きい実装ではエージェントも選べる。`relay-post` は台帳や再開が必要な場合に個別に使える。

## 構成

| パス | 内容 |
|---|---|
| `skills/common/` | Claude・Codex・agy に配るスキル（自作。上流を起点にしたものは下記「備考」参照） |
| `skills/claude/` | Claude 専用のスキル |
| `skills/agy/` | agy 専用のスキル |
| `rules/` | 常時ロードの rules（`~/.claude/rules` から symlink、agy へは .md 単位でリンク）。agy は frontmatter の `trigger` が無い rules を黙って捨てるので、各ファイルに `trigger: always_on` を付ける |
| `agents/` | サブエージェント定義（自環境防御用の defense 系） |
| `hooks/` | relay の停止宣言（`RELAY-STATUS: DONE / BLOCKED`）を通知する Stop hook（Claude Code と agy の両対応）と、WSL から Windows のトーストを出す常駐スクリプト。使い方は `relay/README.md`。SessionStart hook（agy の `agy-memory.js`、Codex の `codex-memory.js`）は Claude Code と共有するメモリの索引を会話の冒頭へ差し込む |
| `memory/` | Claude Code の自動メモリを Codex と agy から使うための共通部（保存先の決定、書式と索引の維持）と、メモを読み書きする MCP サーバー（`mcp.js`）。node だけで動く |
| `cli/` | 同期 CLI（`dotagents sync`） |
| `relay/` | relay の郵便係（TypeScript + Bun）。実装役とレビュアーの往復を Rex の対話ペイン越しに回し、終了判定をコードで行う。使い方は `relay/README.md` |
| `claude/statusline/` | Rust 製 statusline（stdin 駆動・低 RSS）。`cargo build --release` で `target/release/statusline` を生成 |
| `claude/keybindings.json` | Claude Code キーバインド設定 |

## 導入

同期は `cli/` の `dotagents sync` が行い、Claude・agy の設定と Codex の `~/.agents/skills/` にリンクを張る。Codex の `~/.codex/AGENTS.md` は共通指示と選択中の口調から生成する。Grok CLI は共通指示・rules・スキルを `~/.claude` と `~/.agents` から直接読むため、口調だけを `~/.grok/rules/output-style.md` に生成する（`~/.grok` があるホストのみ）。`codex/agents/*.toml` は `~/.codex/agents/` に配り、`settings/codex/hooks.json` は `~/.codex/hooks.json` にリンクし、`mcp/codex.json` は `~/.codex/config.toml` に書き込む。
非公開資産と統合した親リポジトリ（dotagents-private）の submodule として `~/.config/dotagents/pub` に置くのが正位置。

`skills/` の分け方は次のとおり。

- `common`: Claude・Codex・agy に配る
- `claude`: Claude 専用
- `agy`: agy 専用
- `codex`: Codex 専用

## 備考

- `rules/i-have-adhd.md` は [ayghri/i-have-adhd](https://github.com/ayghri/i-have-adhd)（MIT License, Copyright (c) 2026 Ayoub Ghriss）の SKILL.md を日本語へ改変・圧縮したもの。適用範囲を「ユーザーの確認・行動を求める出力」に絞り、文体は [k16shikano 氏の日本語ライティング規範 gist](https://gist.github.com/k16shikano/eb2929f13ed19c97188393d297be8432)（Unlicense）を参考にした
- `skills/common/creating-pull-requests/references/en.md` は [google/eng-practices](https://github.com/google/eng-practices) の CL description ガイドライン（CC-BY 3.0, Copyright Google LLC）を基礎に大幅改変したもの。[tdhopper/dotfiles2.0](https://github.com/tdhopper/dotfiles2.0) の creating-pull-requests スキルから手法上の着想を得ているが、同リポジトリはライセンス表示が無いため文章表現は全面的に独自へ書き下ろしている（詳細は`PROVENANCE-en.md`）
- `skills/common/creating-pull-requests/references/ja.md` は日本語 OSS のマージ済み PR 約 150 件の実地調査に基づく自作。`references/examples.md` に出典 URL 明記付きで公開 PR 本文の引用を含む（詳細は`PROVENANCE-ja.md`）
- `agents/defense-*` と `skills/claude/nixos-validate` は自作。構成・観点は Anthropic の claude-security プラグイン（着想のみ。同プラグインは再配布不可のため文章は複製していない）、[anthropics/defending-code-reference-harness](https://github.com/anthropics/defending-code-reference-harness)（Apache-2.0）、[lian-yue/finecomb](https://github.com/lian-yue/finecomb)（Apache-2.0）、[mukul975/Anthropic-Cybersecurity-Skills](https://github.com/mukul975/Anthropic-Cybersecurity-Skills)（Apache-2.0）、[VoltAgent/awesome-claude-code-subagents](https://github.com/VoltAgent/awesome-claude-code-subagents)（MIT）を参考にした（詳細は `agents/PROVENANCE.md`）
- `memory/` の、メモリの写しを作らず、サンドボックスの外で動く MCP ツールに読み書きを任せる構成は [yagcioglutoprak/crossmem](https://github.com/yagcioglutoprak/crossmem)（MIT License, Copyright (c) 2026 Toprak Yagcioglu）から着想を得た。コードは複製していない
