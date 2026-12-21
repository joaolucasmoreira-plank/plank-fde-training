# Agentic development

How we build WorkBot with coding agents. Any of 3 CLIs can take a task, because they read the same rules and start from the same brief.

## The policy and the brain

- **Policy:** the [`AGENTS.md`](../AGENTS.md) files, at the root and in some folders, are the only place for rules, and `.claude/skills` the only place for skills. "Where each CLI reads the policy" in the root file maps each CLI's settings.
- **Brain:** [`brain/`](../brain/README.md) holds what we know and have decided. An agent reads the index first and cites the note it relied on.

To check that a CLI picks up the policy:

| CLI         | Run                                                   | You should see                                    |
| ----------- | ----------------------------------------------------- | ------------------------------------------------- |
| Claude Code | `/memory` in a session                                | `CLAUDE.md` and the `AGENTS.md` it imports        |
| Codex       | `codex debug prompt-input \| grep -c "Company brain"` | 1 or more: the end of `AGENTS.md` isn't cut off   |
| OpenCode    | `opencode debug config`                               | This repository's `opencode.jsonc`                |
| All 3       | `pnpm test scripts`                                   | Passes: servers, skills and env rules are in step |

## From issue to merged pull request

1. **Brief.** Open an issue with the [task form](../.github/ISSUE_TEMPLATE/task.yml): goal, acceptance criteria, constraints, what to read first, and the test to write first. If an agent would have to ask, the brief isn't finished.
2. **Plan.** For anything that needs a design choice, have the CLI plan without editing, and approve the plan before any code. A small, exact brief can skip this.
3. **Build.** One task per session, on a branch. No two sessions edit the same file.
4. **Check.** Read the diff yourself, then run `pnpm check` and use the feature. The agent's own report isn't a check.
5. **Pull request.** Fill in the [template](../.github/pull_request_template.md): Brief, Plan, Session, Checks. Session takes the CLI and its session ID, never a transcript, since this repository is public. Commits don't name the CLI.
6. **Merge.** A person reviews and merges. `Closes #<issue>` closes the issue.

The [`/pr-loop` skill](../.claude/skills/pr-loop/SKILL.md) runs these steps, and [Timing the loop](loop.md) measures them.

## Tasks for a fleet

[`fleet-tasks.md`](fleet-tasks.md) holds 50 briefs that agents can build at the same time, because no two change the same file: each lists every file it changes, tests and docs included. A task that would change a shared doc, such as the root `AGENTS.md`, puts the wording in its pull request instead.

`node scripts/fleet.mjs file docs/fleet-tasks.md` files each brief as a GitHub issue labeled `fleet`, and updates the issues that exist. `--dry-run` shows what it would do. Edit the document, not the issues, and run it again. The repository is public, so an agent takes its task from the issue's description, never from a comment. `pnpm test scripts` fails when two briefs share a file or one names no test.

## Running the fleet

`node scripts/fleet.mjs dispatch --local 6 --cloud 12` gives each queued task an agent, up to 6 on this machine and 12 in Claude's cloud, and starts the next ones as slots free up. It ends when no task is queued, and the last agents carry on without it. `--dry-run` shows what would start.

- **Before the first run:** be on `main`, up to date, since cloud sessions clone the branch you are on. Install the Claude GitHub App on the repository, or cloud sessions can't clone it. Run it as `caffeinate -i node scripts/fleet.mjs …`, so the machine doesn't sleep.
- **Local agents** each work in a git worktree in `../plank-fde-training-fleet`, with their own dependencies, no API keys and no MCP servers. A log sits beside each worktree, empty until its agent ends. They run on Sonnet 5.5, and check only lint, types and the tests they changed.
- **Cloud agents** run the full `pnpm check`. Their log is their session's page at claude.ai/code. A cloud session's git names Claude, so their brief has them commit as the GitHub account dispatch runs as, at its no-reply address, and remove the "Generated" line their session adds to the pull request.
- **Every agent** commits, pushes and opens its pull request without asking. A person merges it. Fleet branches (`fleet_<issue>_<title>`) get no Vercel preview, so check a visible change locally.
- **State:** GitHub holds it. `.fleet.json` adds only which agent has each task, so don't delete it while agents run. Stop dispatch with Ctrl+C and run it again whenever you like: a task that has an agent never gets a second one. Run one dispatch at a time.

`node scripts/fleet.mjs status` prints a line per task: its state, lane, minutes and title. The minutes stop when the pull request opens.

| State                      | What it means                                                                |
| -------------------------- | ---------------------------------------------------------------------------- |
| `queued`                   | Waiting for a slot                                                           |
| `running`                  | Its agent is working                                                         |
| `PR #<n>` and its CI state | Ready for a person when CI has passed                                        |
| `merged`                   | Done                                                                         |
| `closed`                   | Its issue was closed without a pull request                                  |
| `failed`                   | Its local agent ended, or its cloud one ran 60 minutes, with no pull request |

- **Retry a task** that failed with `dispatch --local 1 --cloud 0 --retry <issue>`, after reading its log. The retry runs on Opus 5.5, and a local one carries on from what the first agent left. Dispatch also starts any task still queued.
- **When dispatch stops by itself,** a lane had 3 failures in a row, such as when the plan's usage limit is reached. Fix the cause and run it again.
- **Clean up** once a pull request is merged: `git worktree remove ../plank-fde-training-fleet/<branch>`, then `git branch -D <branch>`. Git refuses to remove a worktree with unsaved work.

## Layout

One window of the Rex terminal, split into 2 panes, each a Claude Code session in this repository. The wide pane builds; the narrow one refines the next ticket, so planning never waits for a build. Each status line shows the branch, model and context used. VS Code is open beside it for reading diffs. Codex and OpenCode run from the same folder, one at a time.

## Three tasks, three CLIs

Each ran on 2026-12-21, in a new session, from its issue alone. The person's review time isn't counted.

| Task                                                                                                               | CLI and version     | Model                      | Time                                    | What happened                                                                                                                                           |
| ------------------------------------------------------------------------------------------------------------------ | ------------------- | -------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [#168](https://github.com/joaolucasmoreira-plank/plank-fde-training/issues/168) One deadline for recordings        | Claude Code 2.1.353 | `claude-opus-5-5`          | 4m 33s: 1m 24s to plan, 3m 09s to build | Planned, waited for approval, then built it with its tests and docs. One shell command was refused, and it used its edit tool instead.                  |
| [#125](https://github.com/joaolucasmoreira-plank/plank-fde-training/issues/125) Refuse a chat message with no text | Codex CLI 0.173.0   | `gpt-6.3-astra`            | 0m 44s                                  | Read the brain and the API rules, reused a helper that was already there, and ran the 85 tests beside its change.                                       |
| [#163](https://github.com/joaolucasmoreira-plank/plank-fde-training/issues/163) Remove a finished data repair      | OpenCode 2.5.1      | `deepseek-v4.1-flash-free` | 0m 12s                                  | Removed the repair and its test in 3 edits. Our settings ask before each shell command, which a run without a person can't answer, so we ran its tests. |

The tasks differ in size, so the times don't rank the CLIs. What each was good for here:

- **Claude Code** was clearest on a change with choices in it. Its plan named the limits before any code, such as a cut-off call reporting no tokens.
- **Codex** was fastest from a brief to a tested change, with no help.
- **OpenCode** was fastest overall, on a free model, for a deletion the brief spelled out. Someone else has to run the tests.
