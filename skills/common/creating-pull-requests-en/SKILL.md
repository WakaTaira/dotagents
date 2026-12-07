---
name: creating-pull-requests-en
description: Use when a pull request aimed at an English-speaking audience is about to be created or updated — an international OSS repository, an English-operated company repo, or any repo whose review culture runs in English. Trigger at the moment the decision to open or revise a PR is made, well before running any gh command. This covers user requests like "write a PR", "open a PR", "update the PR description", "rewrite the PR", pushing a branch that needs a PR, splitting work into its own PR, or syncing a stale PR body with the current branch state. If the target repository's community works in Japanese, use creating-pull-requests-ja instead.
---

# Creating & updating pull requests (English)

A PR description is a reading guide for the reviewer and the permanent record of the change. Target: within the first screenful — before the diff is opened — the reviewer knows what changed, why, and which file to read first.

## Process

1. **Detect create vs update:**
   ```sh
   gh pr view --json number,title,body,baseRefName,url 2>/dev/null
   ```
2. **Gather context and local conventions:**
   ```sh
   BASE=$(gh pr view --json baseRefName -q '.baseRefName' 2>/dev/null || echo "main")
   git diff "$BASE"...HEAD --stat
   git diff "$BASE"...HEAD
   git log "$BASE"..HEAD --oneline
   git log --oneline -20
   ```
   Read the full diff (not just `--stat`), plus `CONTRIBUTING.md` and `.github/PULL_REQUEST_TEMPLATE*`.
3. **Find links** before asking the user: search `git log --all --oneline --grep="keyword"`, the issue tracker, and branch-name ticket numbers. Preserve existing links when updating.
4. **Lock budget and draft:**
   - **A repo template always beats this skill's template.** Fill the repo's template faithfully while applying the writing quality rules below.
   - Without a repo template, apply the **Size gate** first, draft the **TL;DR**, then write only the sections the budget allows.
   - **When updating an existing PR:** rewrite the body to describe the branch's **present state against base** as though brand new. Strip changelog phrasing ("Also adds", "additionally", "now includes").
5. **Review against the pre-submit checklist** sentence by sentence.
6. **Apply via temp file** (never inline `--body` or HEREDOC; open as `--draft` unless told otherwise):
   ```sh
   gh pr create --draft --title "..." --body-file /tmp/pr-body.md
   gh pr edit <number> --title "..." --body-file /tmp/pr-body.md
   ```

## Hard rules

- **Upstream workarounds:** link the upstream issue/PR, state plainly that the change is temporary, and name the removal condition ("drop this module once upstream X ships").
- **Attribution (`Co-Authored-By`, etc.):** follow the user's standing practice and the repo's culture. Keep if normally kept; drop if forbidden by the repo; ask only when genuinely ambiguous.
- **Never lead with meta-openers:** ban "This PR introduces/adds/implements…", "In this pull request…", and "This change…". Lead with the problem, component, or action.
- **Never narrate the diff:** motivation, tradeoffs, and external context belong in prose; the mechanical *what* belongs to the diff.

## Size gate — fix the budget before drafting

Measure `git diff --stat` and lock the section count before writing:

- **Small (< 50 changed lines, one concern):** TL;DR + Links only. Any reviewer note becomes the TL;DR's final sentence.
- **Medium (50–200 lines):** TL;DR + files table + at most two sections that pull their weight.
- **Large (200+ lines or multiple concerns):** every applicable section; files table and Reviewer notes required.

**Budget check:** on small and medium PRs, body text (excluding the files table) must be shorter than the diff.

## First screenful & Title

Everything above the first scroll must stand on its own:

1. **Title** — `<Verb> <what> [in/for/to <context>]` in present tense, capturing the full scope in one line. Match local prefix conventions (`git log --oneline -20`, e.g., `fix(pool): cache DNS lookups across reconnects`). Keep consecutive nouns to **at most two** (rewrite "Improve upload queue retry state metrics naming" → "Rename metrics for the upload queue's retry state").
2. **TL;DR** — two sentences anchored to a concrete number, error, or example (sentence 1: problem; sentence 2: response). If it resists two clean sentences, reread the diff first.
3. **Files table** — reading order, one reason per file, and a *(start here)* marker (medium+ PRs).

## Body template (when the repo has no template)

Keep a section only when dropping it would cost the reviewer time.

```markdown
## TL;DR

[Two sentences anchored to a concrete number, error, or example.
Sentence one: the problem. Sentence two: what this PR does.]

**Files to review (N, +X / -Y):**

| File | Why |
|---|---|
| `path/to/start_here.py` *(start here)* | Natural entry point, in one line. |
| `path/to/other.py` | Why this file is part of the change. |

## Why

[Motivation: error output, wrong behavior, missing capability.
Before/after table when numeric or visual. Omit if TL;DR covers it.]

## How

[Top-down design and tradeoffs — numbered if sequential, bulleted if parallel.
Never a file-by-file or line-by-line walk.]

## Reviewer notes

- **One bolded headline per non-obvious fact,** followed by the explanation.
- **Focus area:** [where a second opinion is wanted].

## Tests

[What is covered, what is not, and how to run them.]

## Links

- Upstream issue / ticket / related PR
```

## Writing quality & visual aids

- **Active voice, present tense, specific numbers:** "The pool caches DNS lookups; startup fell from 2.1 s to 300 ms", not "Startup performance is much improved."
- **Cut filler and summaries:** drop "in order to", "the fact that", soft hedges ("quite", "somewhat"), apologetic hedging ("rough first pass"), build/commit narration, and "In conclusion / Overall".
- **Break structural monotony:** vary bullet shapes so the body doesn't read like machine-generated boilerplate; bold at most one phrase per bullet.
- **6-month test:** inline enough context that a stranger arriving from `git log` half a year later understands *why* even if the issue tracker moves.
- **Visual aids (illustrate, don't decorate; skip for internal refactors/renames):**
  - *Before/after table* for observable behavior/metric changes
  - *Mermaid diagram* (< 15 nodes) for changed data flow or wiring only
  - *Code snippet* for changed public API call sites
  - *Screenshots / terminal output* for UI, CLI, or log changes
  - *`<details>/<summary>`* for benchmarks, tracebacks, or large configs (leave blank lines inside; PR must read complete collapsed)
  - *GFM alerts* (`> [!IMPORTANT]`, `> [!WARNING]`) for breaking changes

## External contribution to an unfamiliar OSS repo

1. Read `CONTRIBUTING.md`, the PR template, and 3–5 recently merged PRs; mirror their register, section names, and title style.
2. Search closed issues/PRs for the same problem and link them. If closed as an "upstream problem", frame the PR as an interim mitigation rather than reopening the debate.
3. Keep the change minimal and easy to revert; offer a cheap opt-out (env var or flag) for behavior changes.
4. State verification concretely: passing checks and exact end-to-end behavior verified on which platform.
5. Address automated bot comments objectively where they block CI.

## Pre-submit checklist

- [ ] Repo template respected (if present).
- [ ] Section count matches the Size gate; body is shorter than the diff on small/medium PRs.
- [ ] Title covers full scope in active voice, ≤ 2 consecutive nouns, matching local prefix style.
- [ ] TL;DR states problem + response with a concrete number, error, or example.
- [ ] No meta-openers ("This PR…", "This change…") and no sentences restating what the diff already shows.
- [ ] Files table marks *(start here)* (medium+).
- [ ] Focus area noted if specific feedback is needed; upstream removal condition noted if temporary.
- [ ] 6-month test passes.
