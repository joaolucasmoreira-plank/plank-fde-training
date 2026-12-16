@AGENTS.md

In this project, the tasks are divided in days specified at the FDE course website. Each day will work like this:

1. The user will send the raw requirements from a specific task, that will be refined using /refine-issue until the user approves. When they do, a ticket in Linear will be created with Title, Overview and Acceptance Criteria / Criterion;
2. Each Linear ticket goes through /pr-loop, and the final merge will always be made by the user.
3. 1 and 2 will be repeated until the day ends.
4. At the end of the day, /repo-overview Day N reviews the whole repository.
5. Then, /issues-overview Day N sorts what it found and proposes issues. Those are created only when the user approves.

## Principles

- Keep it simple: the fewest concepts, abstractions and lines that meet the acceptance criteria. No speculative scaffolding.
- Validate at every boundary (requests, model output, files, the database). Fail loudly; don't salvage malformed input.
- Type things so that invalid states can't be written, or are rejected when parsed.
