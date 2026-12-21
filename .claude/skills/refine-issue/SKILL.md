---
name: refine-issue
description: Turn the raw text of a course task into a WB ticket by discussing it with the user until it's ready, then create it in Linear following the project's ticket pattern. Use when the user runs /refine-issue with a task pasted from the course website, or asks to refine a task into a Linear ticket.
argument-hint: "[raw task text from the course website]"
---

Refine this task into a WB ticket:

$ARGUMENTS

The user pastes the task as the course website gives it. The text may be loose, partial or written for someone else's stack. Turn it into a ticket that fits WorkBot as it stands today, talk it through with the user until they say it's good, and only then create it in Linear.

Don't write code, open branches or create anything in Linear before the user approves the ticket. Invoking this skill isn't approval.

## 1. Read the task against the repo

1. If `$ARGUMENTS` is empty, ask the user to paste the task, then stop.
2. Read what the task touches, so the ticket speaks about the real code: the root `AGENTS.md`, the folder `AGENTS.md` files involved, and the routes, components, `src/lib/` modules, tests and MCP servers it would change. Note what already exists, so the ticket doesn't ask for it again.
3. Look for overlap in Linear and GitHub:
   - `list_issues` in project "FDE Course" (team WorkBotJoaoMoreira), with fields `id`, `title`, `projectMilestone`, `status` and `labels`. Note the next free WB number, the current day's milestone, and any ticket that already covers part of the task.
   - `gh issue list --state open --limit 100 --json number,title,labels`. Name any issue from `/issues-overview` the task would fix or must work with.
4. If the task has a UI, ask whether there's a Figma design for it. When there is, read it and follow it, and link it in the ticket.

## 2. Draft the ticket

A ticket has 3 parts: a title, an overview and acceptance criteria. Show the draft in this shape, the same as the WB tickets the user wrote (WB-12 is a good example):

```
**WB-<n>: <title>**
Milestone: Day <n> · Priority: <Urgent | High | Medium | Low> · Labels: <S | M | L>, <Feature | Improvement | Bug>

<Overview: what's missing or wrong today and what this ticket changes, in a few plain sentences for a person. Add a short list only when the task has several pieces.>

Acceptance criteria:

- [ ] <something you can check on the preview or in a test, one per line>;
- [ ] ...
```

- **Title:** short, as a noun phrase or in the imperative, like the existing ones: "Detail page", "Delete a request", "Track the intake funnel".
- **Overview:** say what to build and why, not how. Decisions from the discussion that change what gets built go here or in the criteria. Leave out files, functions and implementation plans: `/pr-loop` adds them in the ticket's "Agent notes" while the work moves.
- **Acceptance criteria:** concrete and checkable. They're ticked one by one later, only when verified, so each must be something the preview, production or a test can show. A single criterion is fine.
- **Size**, **type** and **priority** are Linear fields, not part of the description:
  - Size: S is a few files and one PR, M is several pieces or a new module, L is cross-cutting (a new data store, auth). Split a task bigger than L into tickets, and say so.
  - Type: Feature for something users or agents can do that they couldn't, Improvement for making what exists better, Bug for fixing it.
  - Priority: what the task says, or how much later tickets depend on it. Say why when you choose it.

Then list, under the draft:

- **Changed from the course text:** what you adapted, dropped or added, and why. For example, the task names a library we don't use, or asks for something WB-12 already built.
- **Open questions:** only the ones whose answer changes the ticket. Recommend an answer for each.

## 3. Discuss until it's good

The user answers, pushes back or changes the scope. Update the draft and show it again, whole, each time, so the latest version is always on screen. Keep the open questions list current: drop the answered ones.

Keep going until the user says it's good, for example "good", "create it" or "approved". A reply that only answers questions isn't approval: show the updated draft and ask.

## 4. Create the ticket in Linear

Once the user approves, check with `list_issues` that no ticket with this title was created meanwhile, then create it with `save_issue`:

- team WorkBotJoaoMoreira, project "FDE Course", milestone the day agreed (the current one unless the user said otherwise);
- assignee `me`;
- the agreed title, priority, size and type labels;
- the description as approved: the overview, then the acceptance criteria, with no "Agent notes" yet.

Leave the status at the team default. Read it back with `get_issue` and check that the labels, milestone and description landed as approved.

## 5. Report

Give the ticket's id, title and link, its milestone, priority and labels. Then one line on what's next: start it with `/pr-loop WB-<n>` when the user is ready. Don't start it yourself.
