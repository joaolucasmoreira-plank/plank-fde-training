---
name: pr-review
description: Review a pull request, or the current branch, with the bug-hunter, performance-reviewer and security-reviewer agents, then merge their findings into one review grouped by severity with a verdict. Use when the user runs /pr-review [number] or asks for a full review of a PR or branch.
argument-hint: "[pr-number]"
---

Review `$ARGUMENTS`.

## 1. Pick the diff

- If a pull request number was given, the diff command is `gh pr diff <n>`. Run `gh pr view <n> --json number,title,state,headRefOid` to check the PR exists and to get its head commit. Make sure that commit is in the local repository, so reviewers can read files with `git show`: if `git cat-file -e <head-commit>` fails, run `git fetch origin pull/<n>/head`, and stop if the commit is still missing.
- If nothing was given, the diff command is `git diff main...HEAD`, the current branch's changes since it left `main`. If it prints nothing, say there is nothing to review and stop.
- If the argument isn't a number, ask for a PR number and stop.

Don't fetch the diff yourself and paste it to the agents. Each agent runs the command itself.

## 2. Run the 3 reviewers

Start `bug-hunter`, `performance-reviewer` and `security-reviewer` together, in one message, so they run in parallel. Give each the same brief:

- The diff command, and that the diff is what's under review.
- For a PR: the working tree may not match the PR, so to read a whole file as the PR left it, use `git show <head-commit>:<path>`.
- To answer in its own format: findings only, most severe first, each with a file, a line and a one-line fix, or `No findings.`

## 3. Check and merge the findings

Every reviewer must finish before you write a verdict. A reviewer has finished when it answers with findings or with `No findings.`. An error, a reply saying it couldn't run the diff command, or no reply doesn't count. Start a reviewer that hasn't finished once more with the same brief. If it still doesn't finish, the review is incomplete: say which reviewer is missing and why, and use the **Incomplete** verdict.

1. **Check:** open the line each finding cites (at the PR's head commit for a PR) and drop any finding the code doesn't support. Count what you drop.
2. **Merge duplicates:** findings about the same problem at the same place become one, keeping the clearest wording and the higher severity, and listing every reviewer that raised it.
3. **Group by severity:** Critical, High, Medium, Low. Leave out empty groups.

## 4. Write the review

Answer with this and nothing else:

```
## Review of <PR #n: title | branch <name>>

### High
- `path/to/file.ts:42`: the problem. **Fix:** one line. _(bug-hunter, security-reviewer)_

### Medium
...

<n> findings from <n> of 3 reviewers; <n> duplicates merged; <n> dropped after checking the code.

**Verdict: <verdict>**
```

The verdict is:

- **Incomplete** if any reviewer didn't finish, whatever the others found. Name the missing reviewers.
- **Request changes** if there is any Critical or High finding.
- **Approve with comments** if there are only Medium or Low findings.
- **Approve** if there are no findings.

If no reviewer found anything, write `No findings.` under the heading, then the counts line and the verdict.

Don't post the review to GitHub, and don't fix anything. The user decides what to act on.
