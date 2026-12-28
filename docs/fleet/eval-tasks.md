# Eval tasks

2 tasks for agents, from Day 25: run the evals in CI, and improve the chat's prompt. They change different files, so they can be worked at the same time.

Each section is a brief with the fields of the [task form](../../.github/ISSUE_TEMPLATE/task.yml), and becomes one GitHub issue labeled `fleet`. [Agentic development](../agentic-development.md) says how to run a fleet.

```
node scripts/fleet.mjs file docs/fleet/eval-tasks.md --dry-run
node scripts/fleet.mjs file docs/fleet/eval-tasks.md
caffeinate -i node scripts/fleet.mjs run --local 2 --cloud 0 --batch 2
```

No agent has a key, so neither can run an eval. The maintainer measures both: the baseline before the fleet starts, the new prompt after the merge, and the workflow with a test pull request.

**The key** is the maintainer's part, done after both tasks are merged, so that it isn't on GitHub while these agents run:

1. Create the environment `evals`, with the maintainer as required reviewer and `refs/pull/*/merge` as its only deployment ref, and `evals_nightly`, with `main` as its only deployment branch. An environment that a workflow names before it exists is created with no protection.
2. Add `ANTHROPIC_API_KEY` to each environment, never to the repository, where any branch's workflow could read it. Use a key made for this, with a low spend limit.
3. Read the whole diff before each approval, `package.json` and the workflow included. The approval is the real control: the pull request brings its own copy of the workflow, so it could take the skips out.

A local agent uses the maintainer's GitHub login, so in a later run it could approve its own. The key's spend limit bounds what that costs. An account of its own for the agents would close it.

## Run the evals on pull requests and every night

Issue: new

### Goal

A pull request that could change WorkBot's answers says how it scores before anyone merges it. Today `pnpm eval --gate` runs only when someone remembers to, so a bad prompt can reach `main` unseen. A new workflow runs the small set on those pull requests and posts the result, and runs every case each night.

### Acceptance criteria

- [ ] `.github/workflows/eval.yml` has 2 jobs, `smoke` for pull requests and `nightly` for the schedule and `workflow_dispatch`, and each runs only for its own events;
- [ ] `smoke` runs only when a file under the paths listed below changed, and a test checks that each listed path exists in the repository;
- [ ] `smoke` is skipped when the pull request comes from a fork, from a branch that starts with `fleet_` or from `dependabot[bot]`;
- [ ] `smoke` runs `pnpm eval --task all --smoke --gate --report <file>`, and is red when the gate fails;
- [ ] It posts the report as one comment, and edits that comment on each push. When the evals end without a report, the comment says so and links the run, so an old PASS never stays;
- [ ] A new push cancels the pull request's older run, one waiting for approval included, and never the nightly one;
- [ ] `smoke` uses the environment `evals` and `nightly` uses `evals_nightly`. `nightly` runs only on `main`;
- [ ] `ANTHROPIC_API_KEY` is the only secret named, apart from the token GitHub gives each run. Only the step that runs `pnpm eval` gets it: never the install, the comment, or the whole job. The step that comments, and the ones that read or push the `eval_scoreboard` branch, are the only `run` steps given GitHub's token;
- [ ] `smoke` can write only to pull requests, `nightly` only to contents, and neither checkout leaves its token on disk (`persist-credentials: false`);
- [ ] `nightly` ends early, before it installs or uses the key, when the `eval_scoreboard` branch's `scoreboard.jsonl` has a line for each of the 3 tasks (`chat`, `extract`, `triage`) with the commit `main` is at. A task missing from it, because a fallback answered that night, means it runs again. The file names a commit by its first 7 characters or more;
- [ ] Otherwise it runs `pnpm eval --task all --record --gate` and adds the lines this run recorded, and no others, to that file. It saves them even when the gate fails, and then the job is red;
- [ ] The first night, with no `eval_scoreboard` branch, creates it. It holds 2 files: `scoreboard.jsonl`, and a `vercel.json` with `{ "git": { "deploymentEnabled": false } }`, so Vercel doesn't build it;
- [ ] When nothing was recorded, nothing is committed.

### Constraints

- The paths, which hold what decides the answers and the scores: `pnpm-lock.yaml`, `content/knowledge/**`, `content/eval/**`, `.github/workflows/eval.yml`, `cli/eval.ts`, `cli/gate.ts`, `cli/golden.ts`, `cli/extraction-eval.ts`, `cli/route-table.ts`, and in `src/lib`: `system-prompt.ts`, `chat.ts`, `eval.ts`, `eval-suite.ts`, `eval-documents.ts`, `intake.ts`, `extract.ts`, `document-model.ts`, `models.ts`, `routing.ts`, `providers.ts`, `tool.ts`, `tools.ts`, `calculator.ts`, `knowledge-tools.ts`, `knowledge.ts`, `front-matter.ts`, `embeddings.ts`, `web.ts`, `tracing.ts`, `scoreboard.ts`, `requests/options.ts` and `requests/model.ts`. Leave out `content/eval/scoreboard.jsonl`, `content/eval/fleet.json` and `content/eval/calibration.json`, which change no answer. The database and config modules are left to the nightly run, since most changes to them have nothing to do with answers.
- Trigger on `pull_request`, never `pull_request_target`: it would run a stranger's code with our secrets.
- Check out the pull request's head by its commit, `github.event.pull_request.head.sha`, not the merge commit or the branch's name. The report then names a commit people can find, and a push after the approval can't swap the code.
- Never put a value a person can write, such as a title or a branch name, inside a `run` script with `${{ }}`. Pass it through `env`.
- Pin each action to a full commit, as `check.yml` does, and use only the 3 actions it uses. `gh` is installed on the runner.
- Set `DATABASE_URL` to `memory://`, so the traces the eval reads back stay in an embedded database. Chrome, which draws the documents, is on `ubuntu-latest`.
- The run at night starts at 03:17 UTC, since GitHub delays jobs at the start of an hour. Give each job a time limit, 15 minutes for `smoke` and 30 for `nightly`.
- Before the nightly eval, add the branch's lines to the end of the checkout's `content/eval/scoreboard.jsonl`, so the report compares with the night before. Changes to that file don't mark the run as `-dirty`.
- Commit at night as `github-actions[bot]`, with its no-reply address. Never push to `main`.
- You can't run the workflow. Say in the pull request that the maintainer tests it, and don't add a key, an environment or a setting.

### Related code and docs

Changes: `.github/workflows/eval.yml`, `scripts/workflows.test.ts`

- `.github/workflows/check.yml`, for the setup steps
- `scripts/workflows.test.ts`, which already checks that every action is pinned
- `cli/AGENTS.md`, the part on `pnpm eval`, and `cli/eval.ts`: what each flag does, and that the report is written before it exits 1. The report file is created empty before the first call
- `src/lib/scoreboard.ts`, `readNightlyRuns`: the page reads `scoreboard.jsonl` at the root of the `eval_scoreboard` branch
- `gh pr comment --help`: `--edit-last` with `--create-if-none`. No other workflow comments

### Test

First, in `scripts/workflows.test.ts`: `eval.yml` names no secret but `secrets.ANTHROPIC_API_KEY`, once in each job, `smoke` names only the environment `evals` and `nightly` only `evals_nightly`, and no other workflow holds the word `secrets` or `environment:`. No workflow uses `pull_request_target`. Then: each listed path exists, with `**` taken off; the checkout of `smoke` uses `github.event.pull_request.head.sha`; the `smoke` job's condition names forks, `fleet_` and `dependabot[bot]`; neither job sets the key for all its steps; and no `run` script holds `${{ github.event` or `${{ github.head_ref`. Read the file as text, as the tests beside it do: don't add a YAML parser.

## Have the chat give a document's path as its source

Issue: new

### Goal

A person who gets an answer about a policy can open the document it came from. The prompt says "name the document you used", so the chat sometimes gives a path, such as `policies/customer-refunds`, and sometimes only a title, such as "Refunds FAQ", which doesn't say where to look. The evals now ask for the path.

### Acceptance criteria

- [ ] The Sources paragraph tells WorkBot to give the path of each document it used, as `cat` shows it, with `policies/customer-refunds` as the example;
- [ ] It says that a title alone isn't enough;
- [ ] The rule covers every answer that rests on a document, one that sends the person to a team included;
- [ ] It asks for no path when no document covers the question;
- [ ] The prompt still has 4 paragraphs and is under 200 words. It has 179 today;
- [ ] The last paragraph's "then the document or the team to contact" becomes "then the document's path, the team to contact, or both", so the 2 rules agree. Nothing else in the other 3 paragraphs changes.

### Constraints

- Change the text only: no tool, model or eval case. Don't write a rule for one case, or quote a question from `content/eval/golden.json`.
- You can't measure it, since your folder has no key. Say in the pull request that the maintainer runs `pnpm eval` before and after the merge, and claim no score.
- This changes `pnpm chat` and the evals only. The web chat keeps its version until an admin adds the new one at `/admin/prompts`.

### Related code and docs

Changes: `src/lib/system-prompt.ts`, `src/lib/system-prompt.test.ts`

- `src/lib/system-prompt.ts`, the second and the last paragraph
- `src/lib/knowledge-tools.ts`, `cat`: its answer has a line `Path: policies/customer-refunds`
- `content/eval/golden.json`, the criteria that say "Gives the path of the document it used"
- `cli/AGENTS.md`, the part on `pnpm eval`

### Test

First, in `src/lib/system-prompt.test.ts`: the second paragraph contains `policies/customer-refunds` and the word "path", and no longer "name the document you used". That example is a real document: check that `content/knowledge/policies/customer-refunds.md` exists. The existing checks on the length and the 4 paragraphs stay.
