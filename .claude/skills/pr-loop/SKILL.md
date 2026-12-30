---
name: pr-loop
description: Ship one Linear ticket through the full AI SDLC loop. Read the ticket and its design, write the spec, build it, review it, run pnpm check, open a pull request with gh pr create --fill, review it with Codex, and check the deploy. Use when the user runs /pr-loop <ticket ID or feature description>.
argument-hint: "<ticket ID, like WB-5, or feature description>"
disable-model-invocation: true
---

Ship this: `$ARGUMENTS`

If nothing was given, ask for a ticket ID or a description and stop.

The user approves every commit, push and pull request, and merges every PR. Never add yourself as a commit author or co-author, and never add a `Co-Authored-By` trailer or Claude attribution to a commit or PR. The PR's Session section is the one place that names the CLI.

## 1. Pick the Linear ticket

1. If the argument is a ticket ID (`WB-5`), read it with the Linear MCP server: `get_issue` for the title, description, acceptance criteria, attachments and links, and `list_comments` for the discussion. If the argument is a description, search for a matching ticket with `list_issues`. If none exists, work from the description and say there is no ticket.
2. Run `git status --porcelain`. If it prints anything, stop and ask the user what to do with those changes, unless they already said to bring them into this PR. The one exception is `docs/explain-like-five.md`, the last ticket's entry from step 8: carry it onto the new branch, commit it with this ticket's change, and say so in the PR's Plan.
3. Run `git switch main && git pull`.
4. Name the branch in snake_case after the change, the way this repo does (`health_endpoint`, `site_header`, `format_hook`). Run `git switch -c <name>`, and tell the user the name.
5. Move the ticket to **In Progress** in Linear.
6. If the ticket is in the **Bug fixing** or **Backlog** milestone, move it to the current day's milestone with `save_issue`, so each day's milestone shows everything shipped that day. The current day is the "Day N" milestone in project "FDE Course" (`list_milestones`) with the latest target date; when several share it, as when two course days fall on one date, take the lowest-numbered of them. If the user named a different day, use that one. Tell the user which milestone the ticket moved from and to. A ticket already in a Day milestone stays where it is.

Without a ticket, skip every Linear action in this loop: the In Progress move, the milestone move, the spec in Agent notes, the ticket ID in the PR, the Done move and the ticket's entry in `docs/explain-like-five.md`. Work from the description, and use it as the source of the acceptance criteria in the spec.

## 2. Read the design

Skip this step if the ticket has no screen (an API, a data model, config).

Look for the design in this order, and use the first one you find:

1. **Figma.** A Figma link in the ticket's description, links or attachments. Load the `/figma-design-to-code` skill, then read the frame through the Figma MCP server: `create_session`, then `get_design_context` and `get_screenshot` on the frame's node.
2. **Linear.** An image in the ticket's description or comments. View it with `extract_images`.
3. **Your own.** If neither has a design, design the screen yourself from the current patterns: read the existing pages and the shadcn/ui components in `src/components/ui/`, and match their layout, spacing, type and components. Say in the spec that the design is yours.

The design is a reference, not code to paste. Build it with the project's own components and Tailwind tokens.

## 3. Write the spec

Write a short spec and show it to the user:

- **What gets built**, in one or two sentences.
- **Acceptance criteria**: the ticket's, refined into checks a reviewer can run. Fix anything wrong in the ticket (a wrong path, a missing case) and say what you changed.
- **Design**: where it came from (Figma, Linear or your own), and any part of it you won't build in this ticket, such as links to features that don't exist yet.
- **Files** you'll add or change, and the **tests** you'll write.
- **Open decisions**: anything the ticket leaves open that changes what gets built. Ask about each one.

Ask the user, as a question on its own line, to approve the spec. Stop until they answer. Once approved, add the spec to the ticket's description in a collapsible "Agent notes" section (`>>> Agent notes` … `>>>`), leaving the rest of the description as it is.

## 4. Build it

Build what the spec says, and nothing more.

- Follow `AGENTS.md`: where files go, Server Components by default, and `src/lib/config.ts` as the only module that reads `process.env`. Read the relevant guide in `node_modules/next/dist/docs/` before using a Next.js API.
- For a new component, follow `.claude/skills/component/SKILL.md`. For a new route handler, follow `.claude/skills/api-route/SKILL.md`. Add shadcn/ui components with the shadcn CLI.
- Add or update the `*.test.ts(x)` file next to any code you change, so the tests cover every acceptance criterion they can.

## 5. Review and iterate

1. Compress the change first: list the new modules, types, fields, flags and abstractions it adds, then delete or inline every one the acceptance criteria don't need. Keep the list and what you cut for the PR comment in step 7.
2. Run `brief-reviewer`, `bug-hunter`, `performance-reviewer` and `security-reviewer` together on the uncommitted change (`git diff main` plus any new files), the way `/pr-review` does, including when your CLI can't start them by name. No pull request exists yet, so paste the approved spec from step 3 into `brief-reviewer`'s prompt as its brief, word for word: its criteria, files, tests and decisions. Check each finding against the code. Fix the real ones that are in scope; list the rest for the user with a reason.
3. Go through the acceptance criteria one by one and check that each holds. For a screen, compare what you built against the design.
4. Use the feature for real: run the app or the CLI and do what a user would do, including one bad input. Tests passing isn't enough. If it can't run here, say why.
5. If anything fails, fix it and repeat from 2. Stop after 3 review rounds: if real problems remain, show them to the user and ask how to go on.

## 6. Run the tests

1. Run `pnpm check`. It restores the tasks whose inputs didn't change, so don't delete the build files first. Use `pnpm check --force`, which runs everything, after a new version of Node or when a restored result looks wrong.
2. If it fails, fix the cause and run it again until it passes. Don't skip or weaken a lint rule or a test to make it pass.
3. Show the user `git status --short` and `git diff --stat`, plus a one-line commit message in the imperative ("Add …", "Fix …") that says what the change does.
4. Ask the user, as a question on its own line, to approve committing, pushing the branch, opening the PR and posting the review log as a PR comment. Stop until they answer.

## 7. Open a pull request

After the user approves:

1. Commit with `git add` and `git commit`, using the approved message and adding nothing else.
2. Run `git push -u origin <branch>`.
3. Run `gh pr create --fill`. Its title and description come from the commit.
   Then set the title to the ticket's ID and name, as `WB-<n>: <ticket title>` (for example `WB-22: Anthropic model provider`), with `gh pr edit <n> --title`. Without a ticket, keep the commit's title.
4. Write the description in a `mktemp` file and set it with `gh pr edit <n> --body-file <file>`. Use the sections of `.github/pull_request_template.md`, in its order:
   - **## Brief**: starts with `Closes WB-<n>.`, so Linear links the PR to the ticket. If the ticket links a GitHub issue, add it on the same line (`Closes WB-<n>. Closes #<issue>.`), so merging the PR closes the issue too. Then the goal, the acceptance criteria and the constraints, as approved in the spec.
   - **## Plan**: what the change does, as bullets that each start with the piece in bold and name its files.
   - **## Session**: a line for each session that produced the work, with the CLI's name and session ID only, such as `Claude Code: <session ID>`. In Claude Code the ID is `$CLAUDE_CODE_SESSION_ID`. Never link or paste a transcript, since the repository is public.
   - **## Checks**: the tests added or changed and what each checks, and that `pnpm check` passes, with the test count. Then **How to check**: what the reviewer does to see it working. For a screen, the direct preview links, built as `https://plank-fde-training-git-<branch without underscores>-plank-fde-training.vercel.app/<path>`, and what to see at desktop and phone widths. With nothing visible, the commands to run locally and what they print, and say there's no UI change.
5. Run the Codex plugin's review of the branch against `main`. It's the same review as `/codex:review`:

   ```
   node "$(ls -d "$HOME"/.claude/plugins/cache/openai-codex/codex/*/scripts/codex-companion.mjs | sort -V | tail -1)" review ""
   ```

   If no `codex-companion.mjs` is found, tell the user to run `/codex:setup` and carry on without it.

6. Post a PR comment with `gh pr comment <n> --body-file <file>`: the compression list and cuts from step 5, then each review finding, from the reviewers and from Codex, and what you did with it or propose to do. The user's approval in step 6 covers this comment.
7. Wait for the PR's checks with `gh pr checks <n> --watch --interval 10`.
8. Report back:
   - The PR link, and whether CI and the Vercel preview passed.
   - The Codex review, as Codex wrote it.
   - For each Codex finding, whether you agree and the fix you propose. Don't change any code until the user decides.

Don't merge the PR. The user checks the preview and merges.

Before pushing a fix to the PR later, run `gh pr view <n> --json state` and make sure it is still `OPEN`. If it has been merged, the fix goes on a new branch.

## 8. Deploy

Merging to `main` deploys to production on Vercel. When the user says the PR is merged:

1. Run `git switch main && git pull`.
2. Wait for the production deploy: the merge commit's `Vercel` status turns `success` in `gh api repos/<owner>/<repo>/commits/$(git rev-parse HEAD)/status --jq '.statuses[] | select(.context == "Vercel") | .state'`. Check every 15 seconds, for up to 5 minutes. (`/api/health` names the commit only to a signed-in person, so it can't tell from outside.)
3. Check each acceptance criterion on production, where it can be checked from outside.
4. If the deploy is live and every criterion passes, move the ticket to **Done** in Linear and tell the user. Otherwise leave it **In Progress**, and tell the user what failed: a deploy that didn't show up within 5 minutes, or the criteria that failed.
5. Once the ticket is **Done**, run `/explainlikeiam5 WB-<n>` to write its entry in `docs/explain-like-five.md`, and show the entry to the user. Leave the file uncommitted: it ships in the next ticket's PR.
