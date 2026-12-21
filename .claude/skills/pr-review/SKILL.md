---
name: pr-review
description: Review a pull request, or the current branch, with the bug-hunter, performance-reviewer and security-reviewer agents, then merge their findings into one review grouped by severity with a verdict. Use when the user runs /pr-review [number] or asks for a full review of a PR or branch.
argument-hint: "[pr-number]"
---

Review `$ARGUMENTS`.

## 1. Pin the diff

Resolve the commits once, before any reviewer starts, so every reviewer and every check in step 3 sees the same snapshot even if someone pushes during the review.

- **A pull request number:** run `gh pr view <n> --json number,title,state,baseRefOid,headRefOid` to check the PR exists and to get its base and head commits. Both must be in the local repository: if `git cat-file -e <commit>` fails for either, fetch from the repository `gh` resolved the PR in, which may not be `origin` in a fork:

  ```
  git fetch "https://github.com/$(gh repo view --json nameWithOwner --jq .nameWithOwner).git" pull/<n>/head <base-commit>
  ```

  Stop if either commit is still missing.

- **No number:** the base is `git rev-parse main` and the head is `git rev-parse HEAD`, the current branch's commits. Uncommitted changes aren't reviewed.
- **Anything else:** ask for a PR number and stop.

The diff command is then `git diff <base-commit>...<head-commit>`, with the full commit hashes. It shows the changes since the branch left its base, the same as GitHub's diff, and it can't change during the review. If it prints nothing, say there is nothing to review and stop.

Don't run the diff yourself and paste it to the agents. Each agent runs the command itself.

## 2. Run the 3 reviewers

Start `bug-hunter`, `performance-reviewer` and `security-reviewer` together, in one message, so they run in parallel. If your CLI can't start a reviewer by name, read its instructions in `.claude/agents/<name>.md` and follow them yourself, one reviewer at a time. Give each the same brief:

- The diff command, and that the diff is what's under review.
- The working tree may not match the head commit, so to read a whole file as it is at the head, use `git show <head-commit>:<path>`.
- To answer in its own format: findings only, most severe first, each with a file, a line and a one-line fix, or `No findings.`

## 3. Check and merge the findings

Every reviewer must finish before you write a verdict. A reviewer has finished when it answers with findings or with `No findings.`. An error, a reply saying it couldn't run the diff command, or no reply doesn't count. Start a reviewer that hasn't finished once more with the same brief. If it still doesn't finish, the review is incomplete: say which reviewer is missing and why, and use the **Incomplete** verdict.

1. **Check:** open the line each finding cites at the head commit (`git show <head-commit>:<path>`) and drop any finding the code doesn't support. Count what you drop.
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
