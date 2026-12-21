---
name: repo-overview
description: Review the whole repository at the end of a day of the SDLC with the bug-hunter, performance-reviewer and security-reviewer agents and a Codex review, run together, and collect their findings for /issues-overview. Use when the user runs /repo-overview [day] or asks for an end-of-day review of the whole repo.
argument-hint: "[day, e.g. Day 6]"
---

Review the whole repository for `$ARGUMENTS`. Each day ships a batch of WB tickets, each through `/pr-loop` and its own PR review. This review looks at the whole codebase afterwards, to catch what slipped between PRs: bugs that only show when the pieces meet, rules that drifted, and problems no single diff showed.

Don't fix anything and don't open issues. `/issues-overview` triages what this finds.

## 1. Pin the snapshot

1. Check the working tree is clean with `git status --short`. If it isn't, say what's uncommitted and ask whether to go on. Uncommitted changes aren't reviewed.
2. Switch to `main` and update it with `git switch main && git pull --ff-only`. Stop if that fails.
3. Note the commit with `git rev-parse --short HEAD`. Every reviewer reviews that commit, and the report names it.
4. Get the root commit with `git rev-list --max-parents=0 HEAD`. It holds only the first README and `.gitignore`, so a diff from it covers the whole repository.

## 2. Run the 4 reviewers together

Start all 4 in one message, so they run in parallel, all in the background. If your CLI can't start a reviewer by name, read its instructions in `.claude/agents/<name>.md` and follow them yourself, one reviewer at a time.

- **`bug-hunter`, `performance-reviewer` and `security-reviewer`:** give each the same brief, adapted to its own focus:
  - The scope is the whole repository at `main` at that commit, not a diff. Name both apps, the root WorkBot app and `site/`, and the folders that matter.
  - Read the root `AGENTS.md` and the folder `AGENTS.md` files first. This Next.js version differs from training data, so check `node_modules/next/dist/docs/` before claiming an API is misused.
  - Skip `node_modules`, `.next` and `pnpm-lock.yaml`.
  - Never read secret values: `.env.example` has the key names. Never write to a database or call a service that changes anything. `pnpm test` and `pnpm typecheck` are fine.
  - Report each finding with its file and line, a concrete failure scenario, and its confidence: confirmed or plausible. Rank them by severity, with no style nits, and list the areas checked and found clean.
  - Point each at what has changed since the last review: run `git log --oneline` and name the day's WB tickets.
- **Codex:** run the codex-companion review with the root commit as its base, saving its output to a temporary folder:

  ```
  node "$(ls -d ~/.claude/plugins/cache/openai-codex/codex/*/scripts/codex-companion.mjs | sort -V | tail -1)" review "--base <root commit>" > <temporary folder>/codex-review-<day>.txt 2>&1
  ```

  Then read the part from `# Codex Review` on. If no `codex-companion.mjs` is found, report Codex as missing and carry on with the other 3.

Wait for all 4 to finish. Don't poll, and don't report early: you're notified as each one finishes. If a reviewer errors or gives no findings and no "checked, clean" list, start it once more with the same brief. If it fails again, report it as missing.

## 3. Report

Answer with this:

```
## <day> repo overview: `main` at `<commit>`

### bug-hunter
- [severity] `path:line`: the problem. Scenario. (confidence)
...
Checked and clean: ...

### security-reviewer
...

### performance-reviewer
...

### Codex
- [P2] `path:line`: the problem.
...

<n> findings from <n> of 4 reviewers. Missing: <reviewer, why>.
```

Give each reviewer's findings as it reported them, condensed but not checked or merged. `/issues-overview` does that. End with one line: run `/issues-overview <day>` to check and triage them.
