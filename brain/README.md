# Company brain

Short, reviewed notes on what we know and have decided, for the people and agents who build WorkBot. Read this index first, open the notes your task touches, and cite the one you relied on, such as "`brain/architecture/decisions.md`, D8".

The brain is not the [knowledge base](../content/knowledge/AGENTS.md). That holds the customer's documents, which WorkBot's assistant answers from. The assistant never reads the brain.

## Index

| Note                                                | What it covers                                             | Reviewed   |
| --------------------------------------------------- | ---------------------------------------------------------- | ---------- |
| [WorkBot](product/workbot.md)                       | Each surface, who uses it, and what WorkBot does not do    | 2026-12-21 |
| [Decisions](architecture/decisions.md)              | What we decided, why, and what reversing it would take     | 2026-12-23 |
| [Principles](architecture/principles.md)            | The 7 rules and 4 questions to check a new design against  | 2026-12-24 |
| [Fieldstone Supply](customers/fieldstone-supply.md) | The customer's teams, documents, requests and our promises | 2026-12-21 |
| [Writing style](style/writing.md)                   | How we write for people, in the app and in the repo        | 2026-12-21 |
| [Code style](style/code.md)                         | How we write code, and where each rule lives               | 2026-12-21 |

## Retention

- Review each note once a month: read it beside the files it links, fix what changed, then set its Reviewed date to that day. A small edit isn't a review.
- A note that goes 90 days without a review moves to `brain/archive/` and leaves the index. To bring one back, review it first.
- Decisions are never archived, however old. A reversed one stays, marked with the one that replaced it.

## Add a note

1. Check that no note, `AGENTS.md` or page in `docs/` already says it. If one does, link to it.
2. Write one topic in one file, `brain/<folder>/<name>.md`, in lowercase words joined by hyphens.
3. Link the file behind every claim taken from code, with a relative inline link, so a reviewer can read the two side by side.
4. Leave out secrets, email addresses, and people's names and details. This repository is public.
5. Add a row to the index with today's date as `YYYY-MM-DD`.
6. Run `pnpm test scripts/brain.test.ts`. It fails when a note is missing from the index, a date isn't valid, or a linked file doesn't exist.
