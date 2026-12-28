---
name: handoff
description: 今の会話を別の AI（codex / agy / claude）へ引き継ぎ、Rex の画面を入れ替える。
argument-hint: <codex|agy|claude> [--force] [最初の依頼]
disable-model-invocation: true
---

この本文が読まれた場合、`/handoff` を横取りする hook（`hooks/handoff.js`）が動いていない。
引き継ぎを自分で行わず、hook が動いていないことと、Rex のコマンドパレットの「Codex へ引き継ぐ」等なら使えることだけを伝えること。
