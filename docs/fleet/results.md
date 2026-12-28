# What the fleet's numbers say

On 2026-12-21, 50 agents took the 50 tasks of [`tasks-1.md`](tasks-1.md), and all 50 were merged. The next day, 16 more took those of [`tasks-2.md`](tasks-2.md), and all 16 were merged too. This page says what the numbers mean, which kinds of task went well, and how to write the next ones. Everything up to [the second run](#the-second-run) is about the first. [Agentic development](../agentic-development.md) says how to run a fleet.

Numbers with a # are GitHub issues, unless they say PR.

## The numbers

`node scripts/fleet.mjs report` prints these from GitHub and `.fleet.json`, which only the machine that ran the fleet has. It counts every task with the `fleet` label, so it now mixes both runs: these numbers are from before the second. `report --json docs/fleet/tasks-1.md` counts only that document's tasks, and writes the numbers `/admin/evals` shows to `content/eval/fleet.json`.

| Measure                | This run                            | What it tells                                         | What it doesn't                                                                                                                              |
| ---------------------- | ----------------------------------- | ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Merged                 | 50 of 50: 25 local, 25 cloud        | Both lanes can finish a task                          | Whether the changes were worth making                                                                                                        |
| First merge to last    | 2 h 50 min, 17.7 an hour            | The pace, pauses included                             | The queue's own speed: 40 of the 50 merged in 42 minutes                                                                                     |
| Brief to merge         | Median 264 min, 90th percentile 333 | How long a filed task waited                          | How long the work took. The issues were filed before the queue was finished, so most of this is us building it                               |
| Agent's start to merge | Median 22 min, 90th percentile 87   | How long a task takes once it has an agent            | The agent's own time, which was a median of 2.5 min to a pull request. The rest is CI, review and waiting for a batch                        |
| Reverted               | 0 of 50 merges                      | No merged change broke `pnpm check` or the small eval | That there were no bugs: the last review of the whole branch found 5. It also misses a revert made by hand, which `.fleet.json` doesn't have |
| Had a fix session      | 1                                   | How often the queue sent a change back                | The 2 tasks that a person fixed                                                                                                              |

A task that was started again (#240, #241) counts from its second start.

The tests went from 2,448 in the first check of the branch to 2,604 in the last. The small eval's mean stayed between 0.95 and 1.00.

**Two pauses** are inside the 2 h 50 min:

- **An hour after the pilot.** #20 and #202 were merged by hand at 21:52 UTC, before the queue existed. The queue's first merge was at 22:56.
- **An hour without a connection.** The run stopped after the merges of 23:38 and carried on when it was started again. The next merge was at 00:37. Nothing was reviewed or merged twice.

## What merged on the first review

The queue reviewed 48 tasks, and approved 45 the first time. The 2 pilots had no queue to review them.

- **One module and its test:** 34 of the 50 tasks changed exactly 2 files, and 30 of those merged on the first review, such as #124, #152, #232 and #242. One was a pilot, and the other 3 are below.
- **A few files with one purpose:** all 15 of the reviewed tasks that changed 3 to 5 files, such as #50, #175 and #208. Their briefs listed every file and said what each one had to do.
- **A bug with its input in the brief:** #234 (a page with no text), #235 (a body that isn't UTF-8) and #238 (an emoji cut in half). The input became the test.

An approval didn't mean that nothing was wrong. The 5 problems found at the end were in #97, #133, #141, #143 and #222, all approved. Reviewers had raised 4 of them, as Low or Medium, which don't stop a merge. They share a shape: **two things happening at once, or a limit**. Two tabs, a reply still streaming at sign-out, two index runs, and text cut at a length. The brief of #97 had even named its case, another open tab, and left it out on purpose.

## What didn't

| Task                                          | What happened                                                                                                                    | Why                                                                                                                                    |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| #133, show where a link goes                  | The review asked for changes: a link that starts with `//` still hid its address. One fix session closed it                      | **A safety rule given by example.** The brief's test cases didn't include that form of link                                            |
| #220, answer the error when cleaning up fails | It went to a person: a log line that the brief had named still held file names, and the test looked only at the last line logged | **A second demand in the constraints.** It wasn't an acceptance criterion, and the title was about the answer, so the agent built that |
| #239, match whole words when scoring          | It went to a person: the brief asked for a list "in the same order" and also "as they are today", which is any order             | **A brief that contradicts the code.** No agent can meet both, and a fix session would have guessed                                    |
| #240 and #241                                 | Their first cloud sessions did nothing, each held a slot for 60 minutes, and the tasks waited until a person started them again  | **Not the task's shape.** A cloud session can't be asked how it is, so a dead one looks busy for 60 minutes                            |
| 24 cloud pull requests                        | Each ended with a "Generated by" line, though the settings and the brief both forbid it                                          | **A rule that only asks.** The queue now takes the line out before each review                                                         |

One batch also failed its check on a test that timed out on a busy machine, and passed on the second try. Reverting has only run in the tests.

## What a person did

- **Before:** approved the 50 briefs, merged the 2 pilots, and changed the briefs after them.
- **During:** started the run, and started it again after the connection dropped. Restarted #240 and #241.
- **Decided 2 tasks:** approved fixes made by hand, in an ordinary session outside the queue, for #220 (PR 274) and #239 (PR 294), and a correction to the brief of #239. The queue reviewed both again before merging them.
- **After:** approved the fixes for the 5 problems, and merged the whole branch into `main` in PR 302.

## The second run

On 2026-12-22, 16 agents took 16 tasks written with the rules below. They merged into `agent_fleet`, and PR 324 brought them into `main`.

| Measure                | Second run                         | First run                 |
| ---------------------- | ---------------------------------- | ------------------------- |
| Merged                 | 16 of 16: 6 local, 10 cloud        | 50 of 50                  |
| First merge to last    | 24 min, and 15 of the 16 in 11 min | 2 h 50 min, with 2 pauses |
| Agent's start to merge | Median 16 min, 90th percentile 20  | Median 22 min, 90th 87    |
| Approved first time    | 15 of 16                           | 45 of 48 reviewed         |
| Had a fix session      | 0                                  | 1                         |
| Reverted               | 0                                  | 0                         |

The times come from when each pull request merged into `agent_fleet`. `report --json` can't give them for this run: it goes by when the issues closed, which was all at once, with PR 324. Don't compare the pace of the 2 runs too closely, since this one was a third of the size.

- **One task went to a person:** #173, whose brief also closed #229. That issue asked for the time to be measured, and the brief said not to measure it. It's rule 5 again: a task that closes a second issue has to meet that issue's criteria too. It merged after a second review, 33 minutes after its agent started.
- **The review of the whole branch found 2 problems, both already raised as Medium:** a test in #218 that would have failed from the next day, and code in lists and quotes that #100 stopped highlighting. Both had been approved with comments, which is rule 10 again.

## The next 50 tasks

Check each brief against these before filing it:

1. **One behavior, in one module, with its test.** Name every file. If it needs more than 5, split it.
2. **Give the input that fails today,** and what should come out. The agent turns it into the first test.
3. **For a safety rule, list the forms to cover.** For a link: `//host`, `mailto:`, a user name before the host, a very long address. Or name the one mechanism that covers them all.
4. **Every demand is an acceptance criterion with a test.** If "don't log file names" is only a constraint, it gets missed. Say what the test must look at, such as every line logged.
5. **Read the code before writing "as today".** Check each criterion against what the code and its tests do now, and against the other criteria.
6. **Say what else can be going on.** For state that is shared, such as storage, tabs or a table, name what happens at the same time and what must win. If you can't, it isn't a fleet task: build it with a person.
7. **Say what happens at the limit** when something is cut, counted or capped: just under it, at it and just over it.
8. **Don't rely on a rule that only asks.** If something must never happen, have the queue or CI check it.
9. **Start the queue before the tasks are filed,** so that the time from brief to merge measures the fleet.
10. **Review the whole branch at the end.** Read the Low and Medium findings again too: 4 of the last 5 problems were already there.
