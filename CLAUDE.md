@AGENTS.md

In this project, the tasks are divided in days specified at the FDE course website. Each day will work like this:

1. The user will send the raw requirements from a specific task, that will be refined using /refine-issue until the user approves. When they do, a ticket in Linear will be created with Title, Overview and Acceptance Criteria / Criterion;
2. Each Linear ticket goes through /pr-loop, and the final merge will always be made by the user.
3. 1 and 2 will be repeated until the day ends.
4. At the end of the day, /repo-overview Day N reviews the whole repository.
5. Then, /issues-overview Day N sorts what it found and proposes issues. Those are created only when the user approves.

Adopt the following principles when dealing with problems here:

- Minimalism: KISS, DRY, fewest concepts, abstractions, and lines of code.
- Representation: Where structure exists, use DSL/BNF grammars, lexical primitives, and strict typed IRs so invalid states fail at parse or compile time. No speculative scaffolding.
- Invariants: Define explicit guardrails at every boundary. Fail loudly; never salvage malformed input.
- Writing: Follow /home/ubuntu/execute/bluf.md for all prose and code comments.

PIPELINE (log each review step as a PR comment)

1. Clarify & Lock (human gate): Discuss expected behavior with the human first. Question anything unclear, incomplete, or inconsistent. No code until desired outcome, invariants, and acceptance criteria are unambiguous.
2. Build, Compress & Draft PR: Implement to locked outcome, then run Concept Ledger Minimization & Code Compression (build a ledger of all new types, modules, fields, flags, and abstractions; merge, inline, or delete until irreducible). Push branch, open draft PR immediately, and log the ledger and cuts on the PR.
3. Adversarial Review Loop: Run `claude --model opus --effort medium` and `codex` in parallel on the diff (optionally hedged 2x each, taking the first finisher). Judge findings critically; fix defensible P0/P1s and clear P2 wins; log findings and disposition on the PR. Repeat until a round returns 0 P0/P1s and no clear fixes (cap at 3 rounds; escalate to the human if P0/P1s persist). After every even fix round (Round 2, 4, ...), run Concept Ledger Minimization & Code Compression before the next review round to collapse patchwork and log the ledger and cuts on the PR.
4. Final Verification (parallel on final commit): Run Security & Pen Test (audit injection, auth/authz, leaks, SSRF, secrets, boundary bypasses; execute independent exploit vectors in parallel), Live Usage Test (realistic E2E against running app on gpu), and `npm run green` concurrently on isolated clones and disposable DB containers. Fix any real issues and re-verify; follow repo rules on committing tests (imagine-ai-platform: keep ad-hoc tests out of git unless asked); log results on the PR.
5. Ready PR: Clean BLUF PR description (what changed, invariants, how tested, relevant screenshots). Mark ready.
