---
name: issues-overview
description: Triage the end-of-day review findings (bug-hunter, performance-reviewer, security-reviewer and Codex) into fix now, fix later and disagree, then, once the user approves, open an issue for each finding to fix. Use when the user runs /issues-overview [day] or asks to turn a day's review into issues.
argument-hint: "[day, e.g. Day 6]"
---

Triage the review of `$ARGUMENTS`. Each day of the SDLC ships a batch of WB tickets. At the end of the day, `/repo-overview` runs the 3 reviewer agents and Codex over the whole repository. This skill turns what they found into decisions and, only after the user approves them, into issues.

## 1. Collect the findings

The findings come from `/repo-overview`: the final reports of `bug-hunter`, `performance-reviewer` and `security-reviewer`, and the Codex review, in this conversation or in files the user names. Note the commit they reviewed: every issue cites it.

If a reviewer's report is missing, say which and ask whether to go on without it. If there are no reports at all, say to run `/repo-overview <day>` first, then stop.

## 2. Check every finding

Open the code each finding cites and confirm it says what the reviewer claims. Drop the ones the code doesn't support. Mark what you couldn't confirm from the code, such as platform settings, as unverified. Merge findings about the same problem into one, and keep the name of every reviewer that raised it.

Then look for duplicates on GitHub: `gh issue list --state all --limit 100 --json number,title,state,labels`. A finding that an open issue already covers gets no new issue: name that issue instead. If a closed issue covers it, say so: it may have come back.

## 3. Triage

Put every finding in one of 3 groups, each with a one-line reason:

- **Fix now:**
  - it breaks behaviour, a rule in an `AGENTS.md` or `CLAUDE.md`, or the tooling agents rely on;
  - or it is cheap and safe to fix: a few lines, no design decision.
- **Fix later:**
  - it is real but doesn't bite at today's scale or data;
  - or it needs a design decision, a measurement or another piece of work first, such as authentication.
- **Disagree:**
  - the behaviour is intended;
  - or the scenario needs an attacker who already has what they would gain;
  - or the code never runs where the reviewer assumed;
  - or the reviewer itself said it isn't an issue.

  Give the concrete reason, not "low priority".

Judge each one yourself. A reviewer's severity is an input, not the answer.

## 4. Propose, and wait for approval

Don't create any GitHub issue or Linear ticket until the user approves. Invoking this skill isn't approval.

Answer with the triage and the issues you propose, then stop:

```
## <day> review: <n> fix now, <n> fix later, <n> disagree

### Fix now
| Proposed issue | Labels | Why now |
| title | bug, fix now | one line |

### Fix later
| Proposed issue | Labels | Why later |

### Disagree
- **"<the finding, in a few words>" (<reviewer>):** the reason.

<n> findings from <reviewers that reported>; <n> merged as duplicates; <n> dropped after checking the code; <n> already covered by issues #…
```

Leave out an empty group. In its own final paragraph, ask whether to open these as GitHub issues. Name the count and the repository, and the labels you would have to create. The user may approve all of them, approve some, move a finding to another group, or ask for Linear tickets as well or instead. Do only what they approved.

## 5. Open the approved issues

Make sure the labels exist, and create the missing ones with `gh label create`:

- `fix now` (`D93F0B`) and `fix later` (`FBCA04`);
- `bug`, `security` (`B60205`) and `performance` (`1D76DB`).

Each issue gets one triage label and one kind label. Never open an issue for **Disagree**.

- **Title:** what to do, in the imperative, in plain words, such as "Answer 503, not 500, when the requests API can't reach the database".
- **Body:** write it to a file in the scratchpad and pass it with `--body-file`, so `$` and backticks survive:

  ```
  <What goes wrong, and when, in 1–3 sentences or a short list.>

  **Where:** `path/to/file.ts:12-30`.

  **Fix:** <the direction, and the tests to add>.

  _Found by: <reviewers>, end-of-day review of <day> on `main` at `<short commit>`._
  ```

After creating them, add each related issue's number, such as `#55`, to the issues that depend on it or overlap with it, with `gh issue edit --body-file`.

If the user approved Linear tickets, create them in that day's milestone, or the next day's if the user says so. Use the same title and body, plus a link to the GitHub issue if there is one.

Don't fix any code. The user decides what goes into the next day's WB tickets.

## 6. Report

Repeat the tables with the real issue links in place of the proposed titles, such as `[#48](url) title`. Say which labels you created, if any, and that no code was changed.
