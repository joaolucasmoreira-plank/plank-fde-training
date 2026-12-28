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

[`fleet/`](fleet/) holds the briefs of each run, a document each, and [the results](fleet/results.md). [`tasks-1.md`](fleet/tasks-1.md) has 50 briefs that agents can build at the same time, because no two change the same file: each lists every file it changes, tests and docs included. A task that would change a shared doc, such as the root `AGENTS.md`, puts the wording in its pull request instead. [`tasks-2.md`](fleet/tasks-2.md) holds the 16 of the second run, [`eval-tasks.md`](fleet/eval-tasks.md) the 2 that put the evals in CI, and any later run gets its own document.

`node scripts/fleet.mjs file docs/fleet/tasks-2.md` files each brief as a GitHub issue labeled `fleet`, and updates the issues that exist. `--dry-run` shows what it would do. Edit the document, not the issues, and run it again. The repository is public, so an agent takes its task from the issue's description, never from a comment. `pnpm test scripts` fails when two briefs of a document share a file or one names no test. File a document only once the one before it is merged, since it refuses to run while another open issue has the label.

## Running the fleet

`node scripts/fleet.mjs dispatch --local 6 --cloud 12` gives each queued task an agent, up to 6 on this machine and 12 in Claude's cloud, and starts the next ones as slots free up. It ends when no task is queued, and the last agents carry on without it. `--dry-run` shows what would start.

- **Before the first run:** be on `main`, up to date, since cloud sessions clone the branch you are on. Install the Claude GitHub App on the repository, or cloud sessions can't clone it. Run it as `caffeinate -i node scripts/fleet.mjs …`, so the machine doesn't sleep.
- **Local agents** each work in a git worktree in `../plank-fde-training-fleet`, with their own dependencies, no API keys and no MCP servers. A log sits beside each worktree, empty until its agent ends. They run on Sonnet 5.5, and check only lint, types and the tests they changed.
- **Cloud agents** run the full `pnpm check`. Their log is their session's page at claude.ai/code. A cloud session's git names Claude, so their brief has them commit as the GitHub account dispatch runs as, at its no-reply address, and remove the "Generated" line their session adds to the pull request.
- **Every agent** commits, pushes and opens its pull request without asking. The review queue or a person merges it. Fleet branches (`fleet_<issue>_<title>`) get no Vercel preview, so check a visible change locally.
- **State:** GitHub holds it. `.fleet.json` adds only which agent has each task, so don't delete it while agents run. Stop dispatch with Ctrl+C and run it again whenever you like: a task that has an agent never gets a second one. Run one dispatch at a time.

`node scripts/fleet.mjs status` prints a line per task: its state, lane, minutes and title. The minutes stop when the pull request opens.

| State                        | What it means                                                                |
| ---------------------------- | ---------------------------------------------------------------------------- |
| `queued`                     | Waiting for a slot                                                           |
| `running`                    | Its agent is working                                                         |
| `PR #<n>` and its CI state   | Ready for review when CI has passed                                          |
| `PR #<n>, approved`          | The next round merges it                                                     |
| `needs a fix`, `being fixed` | Its one fix session is next, or running                                      |
| `needs a person`             | The queue can't settle it: the reason is after the title                     |
| `merged, unchecked`          | In the fleet branch, before its batch was checked                            |
| `merged`                     | Done                                                                         |
| `closed`                     | Its issue was closed without a pull request                                  |
| `failed`                     | Its local agent ended, or its cloud one ran 60 minutes, with no pull request |

- **Retry a task** that failed with `dispatch --local 1 --cloud 0 --retry <issue>`, after reading its log. The retry runs on Opus 5.5, and a local one carries on from what the first agent left. Dispatch also starts any task still queued.
- **When dispatch stops by itself,** a lane had 3 failures in a row, such as when the plan's usage limit is reached. Fix the cause and run it again.
- **Clean up** once a pull request is merged: `git worktree remove ../plank-fde-training-fleet/<branch>`, then `git branch -D <branch>`. Git refuses to remove a worktree with unsaved work.

## Reviewing and merging the fleet

`node scripts/fleet.mjs merge --batch 6` reviews up to 6 pull requests and merges the approved ones into `agent_fleet`, the fleet's shared branch, which it creates from `main`. It never merges into `main` or pushes to it. `node scripts/fleet.mjs run --local 6 --cloud 12 --batch 6` does everything: it dispatches, merges and prints the status every 2 minutes until each task is merged or waiting for a person, then prints the report below. Run only one of `dispatch`, `merge` and `run` at a time, with `caffeinate -i`.

1. **Review.** A pull request is ready when it's open, its CI passed and its head commit hasn't been reviewed. The queue first takes out a "Generated by" line that ends its description, which cloud sessions add against their brief. `/pr-review <n>` then runs 4 reviewers on it: `brief-reviewer` compares it with its issue, and the others look for bugs, slow code and security holes. The session can't edit, push or merge, or read a file outside its folder: `scripts/fleet-review-guard.mjs` decides on each command it runs. The queue posts the review as a comment, with its verdict and commit.
2. **Merge.** **Approve** and **Approve with comments** are squash-merged, only at the commit that was reviewed. A push after the review needs a new one. The branch gets what's new on `main` first. `run` waits for a full batch while other tasks are on their way, so it checks less often.
3. **Check.** After each batch, the whole branch gets `pnpm check`, without keys, then `pnpm eval --task all --smoke --gate`, which fails on a hard failure or a mean under 0.7. The eval is the only step that gets the Anthropic key, and it gets no other. It shows that the chat still answers, not that it's as good as before: a change to a prompt needs the full `pnpm eval`.
4. **Revert.** A failed check runs once more, with no fix session running. If it fails again, the newest change comes out, then the next, until the check passes, and those that weren't the cause go back in. If it fails with the whole batch out, nothing is reverted and the queue stops.
5. **Fix.** **Request changes**, a failed CI and a revert each start a fix session on Opus 5.5, on the same branch, with the review or the log as its brief. A task gets one. After a second failure, it waits for a person. Fix sessions run on this machine and count against `--local`, but one always may run.

**What waits for a person,** in `status` and in the report, with the reason. Read the review on the pull request, then do one of these:

- **Push to its branch,** and the queue reviews it again. If its brief was wrong, correct the issue first.
- **Merge it into `agent_fleet` yourself,** with a squash. The next round checks the branch.
- **Close its issue,** and the queue leaves it alone.

A review that finds a security hole in code already on `main` says only that a person needs to look, since the repository is public. The details are in `../plank-fde-training-fleet/reviews/<pull request>-<commit>.md`. The log of every check is in `checks` beside it.

**The report.** `node scripts/fleet.mjs report` prints how the run went, at any time and without changing anything: tasks merged, merges an hour, the time from brief and from agent's start to merge, reverts, fix sessions, and what waits for a person. A brief's time starts when its issue got the `fleet` label. It covers every task ever filed, not one run. [What the fleet's numbers say](fleet/results.md) explains the first 2 runs', and how to write the next tasks.

**When it stops,** by Ctrl+C or with an error, fix what it says and run it again: it carries on without reviewing or merging anything twice. A review or merge that failed 3 times waits for a person, and gets another chance when you start the queue again. It stops by itself after 3 reviews in a row that couldn't run, such as when the plan's usage limit is reached, and when `agent_fleet` has a commit that came from no pull request.

**What it doesn't guard against:** `pnpm check` runs approved code as you, on this machine, as the local agents do with their own. Its environment has no keys, but the code could still read your files or use your GitHub login.

**At the end,** a person opens one pull request from `agent_fleet` into `main` and merges it with a merge commit, not a squash, so each task keeps its own commit. That merge closes the issues. A task that was reverted and never fixed is closed too, so reopen it: the report names it.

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
