# Writing style

How we write for people: screens, documents, tickets, pull requests and these notes.

## Words

- Use short sentences and plain words. Say "use", not "leverage".
- Speak to the reader as "you", and of the company as "we".
- Give the number, the limit or the date. "Within 30 days" helps; "in a timely manner" doesn't.
- Use one name for one thing throughout. A request is never also a ticket or a case, except where both share [one shape](../../docs/integrations.md#one-shape), as in `find_ticket`.
- Use sentence case in headings and buttons.
- Put what matters most first, then the limits and exceptions.

## Errors

Say what happened and what to do next, in the reader's terms. A refused document gets "WorkBot files invoices, emails, letters and job postings. This doesn't look like one.", from [`src/lib/extract.ts`](../../src/lib/extract.ts). Never show a stack trace, a key or an internal address.

## Where the other rules live

- **Knowledge base documents:** [`content/knowledge/AGENTS.md`](../../content/knowledge/AGENTS.md), which covers front matter, headings that stand on their own, and fictional content only.
- **Tickets:** [the refine-issue skill](../../.claude/skills/refine-issue/SKILL.md), which gives the title, overview and acceptance criteria. Open the overview with an imperative sentence: "Add…", "Create…", "Write…".
- **Commits and pull requests:** [the pr-loop skill](../../.claude/skills/pr-loop/SKILL.md). Commit messages are imperative and say what the change does.
- **Notes in this folder:** [the brain's index](../README.md).
