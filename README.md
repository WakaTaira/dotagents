# dotagents

WakaTaira の Claude Code / Antigravity CLI（agy）資産（公開分）。skills / rules / agents / hooks / relay / statusline / keybindings を単一リポジトリで管理する。

Self-made Claude Code and Antigravity CLI assets: skills, rules, agents, hooks, the relay runner, a Rust statusline, and keybindings.

## 受入テストから進める開発

`/gauntlet` は会話で合意した内容から始まり、実装前の受入テストと、テスト・実装の別ベンダーレビューを扱う。明示して呼ぶほか、難度や回帰の影響が大きい実装ではエージェントも選べる。`relay-post` は台帳や再開が必要な場合に個別に使える。

## 構成

| パス | 内容 |
|---|---|
| `skills/common/` | 両方（Claude / agy）に配るスキル（自作。上流を起点にしたものは下記「備考」参照） |
| `skills/claude/` | Claude 専用のスキル |
| `skills/agy/` | agy 専用のスキル |
| `rules/` | 常時ロードの rules（`~/.claude/rules` から symlink、agy へは .md 単位でリンク）。agy は frontmatter の `trigger` が無い rules を黙って捨てるので、各ファイルに `trigger: always_on` を付ける |
| `agents/` | サブエージェント定義（自環境防御用の defense 系） |
| `hooks/` | relay の停止宣言（`RELAY-STATUS: DONE / BLOCKED`）を通知する Stop hook（Claude Code と agy の両対応）と、WSL から Windows のトーストを出す常駐スクリプト。使い方は `relay/README.md`。agy の SessionStart hook（`agy-memory.js`）は Claude Code と共有するメモリの索引を会話の冒頭へ差し込む |
| `cli/` | 同期 CLI（`dotagents sync`） |
| `relay/` | relay の郵便係（TypeScript + Bun）。実装役とレビュアーの往復を Rex の対話ペイン越しに回し、終了判定をコードで行う。使い方は `relay/README.md` |
| `claude/statusline/` | Rust 製 statusline（stdin 駆動・低 RSS）。`cargo build --release` で `target/release/statusline` を生成 |
| `claude/keybindings.json` | Claude Code キーバインド設定 |

## 導入

同期は `cli/` の `dotagents sync` が行い、ホームの `~/.claude/` と `~/.gemini/` から本リポジトリ内へ symlink を張る。
非公開資産と統合した親リポジトリ（dotagents-private）の submodule として `~/.config/dotagents/pub` に置くのが正位置。

`skills/` の分け方は次のとおり。

- `common`: Claude と agy の両方に配る
- `claude`: 本文が Claude 固有（CLAUDE.local.md・`.claude/` のパス）のもの
- `agy`: agy 専用

## 備考

- `skills/common/grill-me` は [mattpocock/skills](https://github.com/mattpocock/skills) の grill-me 系スキルを起点に大幅に改変・統合したもの（詳細は同ディレクトリの PROVENANCE.md）
- `rules/i-have-adhd.md` は [ayghri/i-have-adhd](https://github.com/ayghri/i-have-adhd)（MIT License, Copyright (c) 2026 Ayoub Ghriss）の SKILL.md を日本語へ改変・圧縮したもの。適用範囲を「ユーザーの確認・行動を求める出力」に絞り、文体は [k16shikano 氏の日本語ライティング規範 gist](https://gist.github.com/k16shikano/eb2929f13ed19c97188393d297be8432)（Unlicense）を参考にした
- `skills/common/creating-pull-requests-en` は [google/eng-practices](https://github.com/google/eng-practices) の CL description ガイドライン（CC-BY 3.0, Copyright Google LLC）を基礎に大幅改変したもの。[tdhopper/dotfiles2.0](https://github.com/tdhopper/dotfiles2.0) の creating-pull-requests スキルから手法上の着想を得ているが、同リポジトリはライセンス表示が無いため文章表現は全面的に独自へ書き下ろしている（詳細は同ディレクトリの PROVENANCE.md）
- `skills/common/creating-pull-requests-ja` は日本語 OSS のマージ済み PR 約 150 件の実地調査に基づく自作。`references/examples.md` に出典 URL 明記付きで公開 PR 本文の引用を含む（詳細は同ディレクトリの PROVENANCE.md）
- `agents/defense-*` と `skills/claude/nixos-validate` は自作。構成・観点は Anthropic の claude-security プラグイン（着想のみ。同プラグインは再配布不可のため文章は複製していない）、[anthropics/defending-code-reference-harness](https://github.com/anthropics/defending-code-reference-harness)（Apache-2.0）、[lian-yue/finecomb](https://github.com/lian-yue/finecomb)（Apache-2.0）、[mukul975/Anthropic-Cybersecurity-Skills](https://github.com/mukul975/Anthropic-Cybersecurity-Skills)（Apache-2.0）、[VoltAgent/awesome-claude-code-subagents](https://github.com/VoltAgent/awesome-claude-code-subagents)（MIT）を参考にした（詳細は `agents/PROVENANCE.md`）
