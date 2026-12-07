---
name: pr-loop
description: Ship one feature through the project's PR loop. Branch off main, build the feature, run pnpm check, open a pull request with gh pr create --fill, and review it with Codex. Use when the user runs /pr-loop <feature description>.
argument-hint: "<feature description>"
disable-model-invocation: true
---

Ship this feature: `$ARGUMENTS`

If no description was given, ask for one and stop.

The user approves every commit, push and pull request, and merges every PR. Never add yourself as a commit author or co-author, and never add a `Co-Authored-By` trailer or Claude attribution to a commit or PR.

## 1. Create a branch

1. Run `git status --porcelain`. If it prints anything, stop and ask the user what to do with those changes.
2. Run `git switch main && git pull`.
3. Name the branch in snake_case after the change, the way this repo does (`health_endpoint`, `site_header`, `format_hook`). Run `git switch -c <name>`, and tell the user the name.

## 2. Build the feature

Build what the description asks for, and nothing more.

- Follow `AGENTS.md`: where files go, Server Components by default, and `src/lib/config.ts` as the only module that reads `process.env`. Read the relevant guide in `node_modules/next/dist/docs/` before using a Next.js API.
- For a new component, follow `.claude/skills/component/SKILL.md`. For a new route handler, follow `.claude/skills/api-route/SKILL.md`.
- Add or update the `*.test.ts(x)` file next to any code you change, so the test covers what the feature adds.
- If the description leaves a decision open that changes what gets built, ask before building it.

## 3. Run pnpm check

1. Delete the build caches so the run matches CI: `rm -rf .next next-env.d.ts tsconfig.tsbuildinfo`.
2. Run `pnpm check`. If it fails, fix the cause and run it again until it passes. Don't skip or weaken a lint rule or a test to make it pass.
3. Show the user `git status --short` and `git diff --stat`, plus a one-line commit message in the imperative ("Add …", "Fix …") that says what the change does.
4. Ask the user, as a question on its own line, to approve committing, pushing the branch and opening the PR. Stop until they answer.

## 4. Open a pull request

After the user approves:

1. Commit with `git add` and `git commit`, using the approved message and adding nothing else.
2. Run `git push -u origin <branch>`.
3. Run `gh pr create --fill`. Its title and description come from the commit.
4. Add a **How to check** section to the description with `gh pr edit <n> --body-file <file>`, keeping what `--fill` wrote. Write the file in a `mktemp` file. The section lists the direct preview links, built as `https://plank-fde-training-git-<branch without underscores>-plank-fde-training.vercel.app/<path>`, and says what to see at desktop and phone widths. Leave it out if the change has nothing visible to check.

## 5. Review it with Codex

1. Run the Codex plugin's review of the current branch against `main`. It's the same review as `/codex:review`:

   ```
   node "$(ls -d "$HOME"/.claude/plugins/cache/openai-codex/codex/*/scripts/codex-companion.mjs | sort -V | tail -1)" review ""
   ```

   If no `codex-companion.mjs` is found, tell the user to run `/codex:setup` and stop.

2. Wait for the PR's checks with `gh pr checks <n> --watch --interval 10`.

3. Report back:
   - The PR link, and whether CI and the Vercel preview passed.
   - The Codex review, as Codex wrote it.
   - For each Codex finding, whether you agree and the fix you propose. Don't change any code until the user decides.

Don't merge the PR. The user checks the preview and merges.

Before pushing a fix to the PR later, run `gh pr view <n> --json state` and make sure it is still `OPEN`. If it has been merged, the fix goes on a new branch.
