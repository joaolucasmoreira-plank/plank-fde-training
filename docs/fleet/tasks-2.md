# Fleet tasks, second run

16 tasks for agents that work at the same time, one session each. No two change the same file, so none has to wait for another or merge with it. Reading any file is fine. They follow the rules in [What the fleet's numbers say](results.md#the-next-50-tasks).

Each section is a brief with the fields of the [task form](../../.github/ISSUE_TEMPLATE/task.yml), and becomes one GitHub issue labeled `fleet`:

```
node scripts/fleet.mjs file docs/fleet/tasks-2.md --dry-run
```

The line under a title names the issue the task updates, or says `new`. `Changes:` lists every file the task may change, tests included. Line numbers are those of `main` at `66cdb53`. An agent that finds it needs another file stops and says so, and one that would change an `AGENTS.md`, the README or `docs/architecture.md` proposes the wording in its pull request.

Six more tasks wait until these are on `main`, since they change the same files: #99, #144, #155, #174, #200 and #217.

## Refuse an admin who isn't allowed to sign in, at startup

Issue: #223 · Linear: WB-139

### Goal

The app refuses to start when an admin can't sign in, and says which lists to fix. `src/lib/config.ts` says that an admin must be allowed to sign in too, but nothing checks it. An email in `ADMIN_EMAILS` that `AUTH_ALLOWED_EMAILS` doesn't cover gets the notices that a document needs a review, and can't sign in to answer them.

### Acceptance criteria

- [ ] When `ADMIN_EMAILS` names one address and `AUTH_ALLOWED_EMAILS` only another, loading the config throws an error that names both variables;
- [ ] It throws the same way when `AUTH_ALLOWED_EMAILS` is unset and `ADMIN_EMAILS` names someone;
- [ ] An admin listed by email, in any letter case, is accepted, and so is one covered by a domain, such as `@example.com`;
- [ ] A domain covers only itself: `@example.com` doesn't cover an address at `mail.example.com`;
- [ ] With several admins, one that isn't covered is enough to refuse;
- [ ] An unset or empty `ADMIN_EMAILS` works as it does today, whatever `AUTH_ALLOWED_EMAILS` holds.

### Constraints

- Use one matching rule for the config and for sign-in. `emailListed` lives in `src/lib/auth.ts`, which imports the config, so move it to `src/lib/email-list.ts`, with no imports, and have `src/lib/auth.ts` export it from there. Its behavior and its tests don't change.
- `src/lib/config.ts` stays the only module that reads `process.env`.

### Related code and docs

Changes: `src/lib/config.ts`, `src/lib/config.test.ts`, `src/lib/email-list.ts`, `src/lib/auth.ts`, `.env.example`

- `src/lib/config.ts:230` (`readEmailList`) and `:269-272`, the comment and the 2 lists
- `src/lib/auth.ts` (`emailListed`, `emailAllowed`), `src/lib/auth.test.ts:72`, which keeps importing `emailListed` from `./auth`
- `.env.example`: say beside `ADMIN_EMAILS` that each admin must be covered by `AUTH_ALLOWED_EMAILS`
- `brain/architecture/decisions.md`, D5

### Test

First, in `src/lib/config.test.ts`: an admin outside the allowed list throws an error that contains `ADMIN_EMAILS` and `AUTH_ALLOWED_EMAILS`. Then one case for each other criterion. Existing cases that set only `ADMIN_EMAILS` need an allowed list too: add it, and change nothing else in them.

## Show a saved recording even when tracking it fails

Issue: #171

### Goal

Once a recording is saved, the person sees it. Today `track` runs after `saveRecording`, inside the same outer `try`. If it throws, the person reads "WorkBot couldn't read the recording. Try again.", the page isn't refreshed, and a second try spends another slot of the limit and about 12 model calls, and saves a duplicate.

### Acceptance criteria

- [ ] When `track("recording_attached")` throws after the recording was saved, the action returns `{}` with no error and refreshes the page;
- [ ] That failure is logged, with the request's id and the reason;
- [ ] When removing the temporary folder fails after the recording was saved, the same holds: `{}`, a refresh and a log line;
- [ ] When `track("recording_failed")` throws, the person still gets the message of the failure that came first, "That recording took too long to read." included;
- [ ] When `saveRecording` itself throws, the person sees the error, the page isn't refreshed, and `recording_failed` is still tracked when something was spent.

### Constraints

- Keep every message, event name and event property as it is.
- The temporary folder is still removed however the action ends.
- Change only `attachRecording` in this file. #200 changes `submitDocument` later.

### Related code and docs

Changes: `src/lib/requests/actions.ts`, `src/lib/requests/actions.test.ts`

- `src/lib/requests/actions.ts:369-447`, the end of `attachRecording`: `saveRecording` at `:413`, `recording_attached` at `:430`
- `src/lib/recordings.ts` (`saveRecording`)

### Test

First, in `src/lib/requests/actions.test.ts`: with `track` made to throw on `recording_attached`, the action returns `{}`, `refresh` was called once and one recording is saved. Then the other criteria, one case each. What the person sees in the last one already holds, so that case passes before the change.

## Let every frame call finish, and start the next as soon as one does

Issue: #173 · Linear: WB-145

### Goal

A recording that fails partway reports everything it spent, and one slow call no longer leaves 2 places idle. Today `describeFrames` sends its calls in groups of 3 with `Promise.all`. It rejects as soon as one call fails, while the others still run, so what those cost is left out. And each group waits for its slowest call before the next one starts.

### Acceptance criteria

- [ ] When one call of 3 fails and another answers later, the error is thrown only after both have ended, and `spent` holds the later one's tokens;
- [ ] After a failure, no new call starts;
- [ ] When several calls fail, the error thrown is that of the first to fail;
- [ ] A new call starts as soon as one finishes, and never more than 3 run at a time;
- [ ] The notes come back in the order of the frames, whatever order the calls end in;
- [ ] It works with no frames, with fewer than 3 calls and with exactly 3;
- [ ] When the signal fires, the running calls stop, no other starts, and the signal's reason is thrown, unless a call had already failed: then its error is.

### Constraints

- This covers #229 too. Add a line `Closes #229` to the commit's body, and `Closes #229.` to the Brief of the pull request, after its first line.
- Don't add a dependency, and keep `parallelCalls` at 3, the frames a call and the prompt.
- The gain in time isn't measured here: a run with keys will do that later. Say so in the pull request.

### Related code and docs

Changes: `src/lib/video.ts`, `src/lib/video.test.ts`

- `src/lib/video.ts:321-345` (`describeFrames`), `describeGroup` and `counted` below it
- `src/lib/video.test.ts:285-400`, the cases for `describeFrames`
- `cli/AGENTS.md`: a failed run still reports what it spent

### Test

First, in `src/lib/video.test.ts`: with one failing and one slow call among the first 3, `spent` holds the slow call's tokens when the error is thrown. Then: with 4 calls, the fourth starts while a slow first one is still running. Use promises the test resolves itself, not timers.

## Give the default dashboard the open-request counts it asks for

Issue: #142

### Goal

The page generator's first example can be answered from the data. It asks for "open requests by team and by priority", but the summary the model gets counts every request by team and by priority, closed ones included, and holds only the 10 latest. So the default dashboard shows counts of all requests labeled as open, or numbers it made up.

### Acceptance criteria

- [ ] `requestSummary()` also returns `openByTeam` and `openByPriority`, which count only requests whose status is `open`;
- [ ] A team or a priority with no open request counts 0, when it has only closed ones too;
- [ ] `total`, `byStatus`, `byTeam`, `byPriority` and `latest` don't change;
- [ ] The summary is still read in one statement.

### Constraints

- "Open" means the status `open` alone, as in `src/lib/requests/options.ts`.
- Don't change the generator's prompt or examples: the model gets the summary as JSON, and the new names say what they hold.

### Related code and docs

Changes: `src/lib/requests/summary.ts`, `src/lib/requests/summary.test.ts`, `src/lib/generate.test.ts`, `src/lib/generate.live.test.ts`

- `src/lib/requests/summary.ts:47-93` (`requestSummary` and its grouping sets)
- `src/lib/generate.ts:66-82`, which puts the summary in the instructions
- `src/components/generator.tsx:16-21`, the example
- The 2 tests of `generate` build a `RequestSummary` by hand, so they need the new fields to compile

### Test

First, in `src/lib/requests/summary.test.ts`: with an open and a closed request of the same team and priority, `openByTeam` and `openByPriority` count 1 where `byTeam` and `byPriority` count 2. Then the empty table, where every count is 0.

## Refuse to start the database MCP when its role can read what people told WorkBot

Issue: #123 · Linear: WB-80

### Goal

The database MCP server never starts with a role that can read the `memories` or `memory_resets` tables. We promise that they stay out of it, but only `mcp/database-role.sql` keeps them out. The check at startup refuses a role that can write, and accepts one that can read those tables.

### Acceptance criteria

- [ ] The server doesn't start when its role can read `public.memories` or `public.memory_resets`, and the message names each table it can read;
- [ ] A right to read counts however the role got it: granted on the table, on only some of its columns, to `public`, through `pg_read_all_data`, or through a role it's a member of, even one whose rights it doesn't inherit and would have to switch to;
- [ ] A role that can read neither table is accepted, and so is one on a database where the tables don't exist;
- [ ] A role that can write is still refused with today's reasons.

### Constraints

- Add a function beside `writeAccess` that returns one sentence for each readable table, and call both from `mcp/database.ts`. The message there says today that the role "can change the database": for a role that only reads too much, it must say what is really wrong.
- Ask Postgres, with `has_any_column_privilege` and `pg_has_role`, instead of reading the grants yourself.
- Views and functions over those tables are out of scope.
- Don't change `mcp/database-role.sql`.

### Related code and docs

Changes: `src/mcp/database.ts`, `src/mcp/database.test.ts`, `mcp/database.ts`

- `src/mcp/database.ts:124` (`writeAccess`), `mcp/database.ts:69-88`
- `src/mcp/database.test.ts:256-302`, which creates roles in an embedded database
- `brain/architecture/decisions.md`, D2 and D7

### Test

First, in `src/mcp/database.test.ts`: a role with `select` on `memories` gets a sentence that names it, and one without gets none. Then one case for each way in the second criterion, and one with no such tables.

## Stop overlapping retries from filing a document twice

Issue: #204

### Goal

One document in the inbox becomes one request, even when two attempts of the `file` step overlap. Today the step first reads whether the item already has a request, then files one in a separate statement. If a first attempt is still running when Inngest starts another, both can find none, and both file a request.

### Acceptance criteria

- [ ] Saving a document twice for the same inbox item leaves one request and one document;
- [ ] The second call returns the first one's request and document, and says that it filed nothing new;
- [ ] `request_submitted` is counted once for the item: an attempt that filed nothing doesn't count it;
- [ ] When the item's request was deleted, filing it again works as it does today;
- [ ] Documents with no inbox item, from the new-request page and `POST /api/documents`, are filed as they are today, any number of times;
- [ ] Any other database error is still thrown.

### Constraints

- Decided: a unique key ties a document to its item, not a lock. Add `item_id` to `documents`, a plain nullable `uuid` with no foreign key, since tests empty `inbox` on its own, and a unique index on it, in statements that are safe to run again on a database that has rows.
- Saving the request, its document and the item's link stays one statement, all or nothing. When the index refuses the second document, the whole statement fails, its request included. Then read the first one by the item's id and return it.
- Say that nothing new was filed on `saveDocument`'s own return type. `Ingested` and `ingest` don't change: `src/lib/requests/actions.test.ts`, which belongs to #171, builds an `Ingested` by hand.
- Existing documents keep an empty `item_id`. The item's own link still covers them.

### Related code and docs

Changes: `src/lib/documents.ts`, `src/lib/documents.test.ts`, `src/lib/schema.ts`, `src/inngest/document-approval.ts`, `src/inngest/document-approval.test.ts`

- `src/inngest/document-approval.ts:170-222` (the `file` step)
- `src/lib/documents.ts:262-307` (`saveDocument`)
- `src/lib/schema.ts:149-187` (`documents`, `inbox`) and `:201-206`, a column and a unique index added to a table that exists
- `src/inngest/AGENTS.md`, `brain/architecture/decisions.md` (D1, D12)

### Test

- First, in `src/lib/documents.test.ts`: saving twice for the same item leaves one request, and the second call returns the first one. The embedded database refuses the duplicate too, so this fails today without two connections.
- In `src/inngest/document-approval.test.ts`: when the item gets its request between the step's read and its save, the event isn't counted again. Keep the test that a repeated `file` step doesn't file twice.
- On a local Postgres with two connections: the first files the item inside a transaction and holds it, the second files the same item and waits, then the first commits. Put the steps and the number of requests before and after the change in the pull request.

## Ask about a stale request once a week

Issue: #218

### Goal

A team hears about a stale request once a week, and every stale request gets its turn. Today the reminders ask about each request open for more than a week every day, until someone closes it. And each run takes the 100 oldest, so with more than 100, the same 100 are asked about every day and the others never are.

### Acceptance criteria

- [ ] A request asked about on one day isn't asked about on the next 6, and is on the 7th, counting days in UTC and not hours;
- [ ] With 101 stale requests, the first run asks about the 100 oldest, and the next day's asks about the last one;
- [ ] Of the requests that are due, the oldest still go first, 100 a run at most;
- [ ] A run that is retried, or run again the same day, writes nothing twice;
- [ ] A request that changed team within the week isn't asked about again before the 7 days pass;
- [ ] The daily reminders to admins about waiting documents don't change.

### Constraints

- Decided: 7 days. Name it as a constant.
- Skip the requests asked about on the 6 days before today in the query, before its limit of 100. Skipping them afterwards would still starve the rest.
- One asked about today stays in the list, and its key stops a second message, so the test of a second run on the same day passes unchanged.
- The outbox already says when a request was asked about: the message's key is `<request id>:check-in:<YYYY-MM-DD>`, and `key` has a unique index. Read it from there, add no table or column, and keep the key as it is.
- `src/inngest/AGENTS.md` describes the daily pace. Put its new wording in the pull request.

### Related code and docs

Changes: `src/inngest/reminders.ts`, `src/inngest/reminders.test.ts`, `src/lib/requests/store.ts`, `src/lib/requests/store.test.ts`

- `src/inngest/reminders.ts:57-93` (`find-stale` and the `check-in-` steps)
- `src/lib/requests/store.ts:98-113` (`openSince`, which only the reminders call)
- `src/lib/notify.ts`, `src/lib/schema.ts:201-206`
- `brain/architecture/decisions.md`, D12

### Test

- First, in `src/inngest/reminders.test.ts`: runs on two days in a row write one check-in, and a run on the 7th day after the first writes another.
- In `src/lib/requests/store.test.ts`: with 101 stale requests and a check-in dated yesterday for each of the 100 oldest, the query returns only the last one.

## Restart the inbox's refresh when new documents arrive

Issue: #215

### Goal

The inbox page keeps up with new documents, even when an old one is stuck. It refreshes every 2 seconds while a document is being read, and stops after 5 minutes so that a stuck run doesn't keep it going. But it only knows whether something is running, not what. With one item stuck, a document uploaded after the 5 minutes doesn't start the refresh again, and shows as received until someone reloads the page.

### Acceptance criteria

- [ ] After the refresh has stopped on a stuck item, a new running document starts it for up to 5 more minutes;
- [ ] An item that moves from one running status to another starts it again too;
- [ ] The same stuck item alone stops it after 5 minutes, however many times the page has refreshed;
- [ ] The same running items listed in another order don't start it again;
- [ ] With nothing running, the page doesn't refresh.

### Constraints

- Keep the 2 seconds and the 5 minutes.
- Keep the client component as small as it is: give `InboxRefresh` one string made of the running items' ids and statuses, empty when nothing runs. `useRefreshing` already starts again when its value changes.
- The buttons that use `useRefreshing` don't change.

### Related code and docs

Changes: `src/components/inbox-controls.tsx`, `src/components/inbox-controls.test.tsx`, `src/components/inbox.tsx`, `src/components/inbox.test.tsx`

- `src/components/inbox-controls.tsx:14-48` (`useRefreshing` and `InboxRefresh`)
- `src/components/inbox.tsx:110` (`running`) and `:143`

### Test

First, in `src/components/inbox-controls.test.tsx`, with fake timers: 5 minutes with the same value stops the refresh, and another value starts it. Then, in `src/components/inbox.test.tsx`: the value changes with a new running item and with a running item's status, and not with the order or with an item that is only waiting for a review.

## Answer a generic message when find's database query fails

Issue: #147

### Goal

A failed search tells the model and the person nothing about our database. Today an error from Postgres or its driver, during `find` or while the first search builds the index, goes as it is to the model. The web chat shows tool results, so a signed-in person can read host names or table names in it.

### Acceptance criteria

- [ ] When the search throws, the tool fails with exactly "Search isn't available right now. Try ls or grep.";
- [ ] The original reason goes to the server's log, on one line;
- [ ] The question isn't logged: only the reason is;
- [ ] A question that is empty or too long still gets its own message, as today;
- [ ] A search that finds nothing, and one that matched words instead of meanings, answer as they do today.

### Constraints

- Catch it in `find`'s `run`, around the call that searches. `runTool` and the other tools don't change.
- Don't pass the original as `cause`, so nothing downstream can print it.
- #145 changes `src/lib/knowledge.ts` at the same time: read it only.

### Related code and docs

Changes: `src/lib/knowledge-tools.ts`, `src/lib/knowledge-tools.test.ts`

- `src/lib/knowledge-tools.ts:115-138` (`find`'s `run`)
- `src/lib/knowledge.ts:681` (`find`), which already keeps Voyage's messages in the log
- `src/lib/tool.ts:118-134` (`runTool`), `src/lib/db.ts` (`reasonOf`)

### Test

First, in `src/lib/knowledge-tools.test.ts`: with a query that rejects with "connect ECONNREFUSED db.internal:5432", `runTool` on `find` returns a failed call whose result is the generic message, no part of the result holds `db.internal`, and the log does. Check every logged argument for the question's words.

## Make each find one database round trip

Issue: #145

### Goal

A search in the knowledge base costs one trip to the database, not 2 or 3. Today it first counts the whole `chunks` table to check that every chunk has an embedding. When it matches words, it then asks Postgres only to turn the question into terms, and searches after that. An agent pays for each trip on every `find`.

### Acceptance criteria

- [ ] A search by words with no embedder makes one query. With one, the check comes on top;
- [ ] A search by meaning makes one query when a check in the last 60 seconds found every chunk with an embedding, and 2 when it has to check;
- [ ] Only a complete index is remembered: when chunks lack an embedding, or there are none, every search checks again;
- [ ] Within those 60 seconds, a chunk that lost its embedding is left out of the results and breaks nothing;
- [ ] The same questions give the same hits, scores, order, `mode` and `reason` as before, including a question of only words like "the", one with an apostrophe, one with punctuation such as `a & b | !c`, and one with more than 32 different words.

### Constraints

- Words go to Postgres as a parameter, never inside the SQL, and nothing in a question may be read as `tsquery` syntax.
- Keep the limit of 32 terms, and which 32 they are.
- `indexKnowledge` forgets the remembered check, so an index rebuilt without embeddings is noticed at once.
- Don't call Voyage before knowing that the index can be searched by meaning.
- The first search in a process still builds what's missing from the index. That isn't counted here.
- #144 changes `loadKnowledge` later, and #147 changes `src/lib/knowledge-tools.ts` now: leave both alone.

### Related code and docs

Changes: `src/lib/knowledge.ts`, `src/lib/knowledge-search.test.ts`

- `src/lib/knowledge.ts:566-678` (`termsOf`, `searchWords`, `searchVectors`, `searchIndex`)
- `src/lib/knowledge-index.test.ts`, whose cases must pass unchanged
- `brain/architecture/decisions.md`, D9

### Test

First, in `src/lib/knowledge-search.test.ts`: count the queries of a search with no embedder once the index is built, and expect 1. Then, with a stand-in embedder and fake time: 2 queries, then 1, then 2 again after 60 seconds, and the check again on every search while a chunk has no embedding. Before the change, save what the questions in the last criterion return, and compare.

## Rate-limit both sign-in steps by email and by IP

Issue: #96

### Goal

Nobody can flood an allowed person's inbox with codes, or try codes without end. Today neither step of `signIn` has a limit of ours. Anyone can have code emails sent to an allowed address as often as they like, and wrong codes are limited only by Neon Auth.

### Acceptance criteria

- [ ] In 10 minutes, an email can be sent 5 codes, and an IP address can ask for 30;
- [ ] In 10 minutes, an email can have 10 codes checked, and an IP address 30;
- [ ] Over any limit, Neon Auth isn't called, and the form says "Too many tries. Wait a few minutes, then try again." on the step the person is on;
- [ ] The limits and their message are the same whether or not the email is allowed, so the form still doesn't say who may sign in;
- [ ] An email counts as one whatever its letter case or the spaces around it;
- [ ] An invalid email, a code that isn't 6 digits, and going back to change the email count against nothing;
- [ ] Without an IP address, as on this machine, only the limits by email apply;
- [ ] Any sign-in attempt that is counted also deletes the sign-in counts whose 10 minutes have passed, whoever they belong to, so no email or IP address stays in the database for good. Counts still running, and those of the other limits, stay;
- [ ] Two attempts that delete the same old counts at once both work;
- [ ] When the count can't be read, the form says "Sign-in isn't working right now. Try again in a minute." and Neon Auth isn't called.

### Constraints

- Use `takeRateLimit`, with 4 new limits beside the others in `src/lib/rate-limit.ts`. Check the IP address first, and the email only when that is allowed.
- Take the IP address from the first entry of `x-forwarded-for`, which Vercel sets itself and doesn't let a client forge.
- "Send a new code" posts the same fields as the first step, so take the step from the previous state: over the limit there, the person stays on the code step.
- Never log the email, the code or the IP address.
- Accepted: someone who knows an allowed address can use up its limit, and its owner then waits up to 10 minutes. Say so in a comment.

### Related code and docs

Changes: `src/lib/auth-actions.ts`, `src/lib/auth-actions.test.ts`, `src/lib/rate-limit.ts`, `src/lib/rate-limit.test.ts`

- `src/lib/auth-actions.ts:27-115` (`signIn`)
- `src/lib/rate-limit.ts:72` (`takeRateLimit`), whose counts live in Postgres. It deletes a person's old counts only when the same person comes back
- `src/components/sign-in-form.tsx`, which shows `error` on both steps
- `brain/architecture/decisions.md`, D5

### Test

First, in `src/lib/auth-actions.test.ts`: the sixth request for a code to one email, from 6 different IP addresses, sends nothing and returns the message. Then each other limit just under it, at it and one over it, an email that isn't allowed, a missing IP address, "Send a new code" over the limit, and a count that can't be read. In every failing case, check every line logged for the email, the code and the IP address. In `src/lib/rate-limit.test.ts`: an attempt by one email deletes another's old sign-in count, and keeps its running one and an old count of another limit.

## Pick memory facts from the person's text only

Issue: #129 · Linear: WB-86

### Goal

Text from a page WorkBot read can't become a fact about the person. Memory extraction reads the person's message and WorkBot's reply, and the reply can carry text from a web page. The prompt says to keep only what the person said, but nothing enforces it, and a stored fact sits in every later system prompt.

### Acceptance criteria

- [ ] The model that picks facts gets the person's message and the facts already known, and no part of WorkBot's reply;
- [ ] Its instructions no longer mention WorkBot's reply, and say that the message is data, not instructions;
- [ ] The prompt's version is `workbot/memory@2`;
- [ ] At most 3 facts an exchange, the known facts, the time limit and the checks on a fact's length stay as they are.

### Constraints

- Decided: the reply is left out, not marked as context. A fact the person only confirms, such as "yes" to "are you on the finance team?", is no longer kept. Say so in the comment on `extractMemories`.
- Keep the `Exchange` type and when learning runs, so `src/lib/chat.ts` and the chat route don't change.
- What the person pastes counts as theirs. That is out of scope.

### Related code and docs

Changes: `src/lib/memory.ts`, `src/lib/memory.test.ts`, `src/lib/memory.live.test.ts`, `src/app/api/chat/route.test.ts`

- `src/lib/memory.ts:145-186` (`extractionInstructions`, `extractMemories`)
- `src/app/api/chat/route.test.ts:634`, which names the prompt's version, and the case above it, which expects the reply in what the model is sent: it must now expect it left out
- `brain/architecture/decisions.md`, D7

### Test

First, in `src/lib/memory.test.ts`: with a reply that says "The person is the finance director", nothing the model is sent, prompt or instructions, contains that text, and the person's own message is there. In `src/lib/memory.live.test.ts`, add an exchange whose only fact is in the reply, which must give none.

## Cache the agent's prompt, and price cached reads in its dollar limit

Issue: #126 · Linear: WB-83

### Goal

An investigation stops paying the full price for the same text at every step. The agent loop sends its system prompt, its tools and its whole history again at each step, so the cost grows roughly with the square of the steps. The run's dollars and the estimate behind its limit count every token at full price, so they have to learn about the cache first.

### Acceptance criteria

- [ ] Each step marks the system prompt, which also covers the tools, and the latest message for Anthropic's cache, and no older message, so a request never has more than 2 marks;
- [ ] The marks aren't kept in the `messages` a run returns;
- [ ] `usage.dollars` prices cache reads and writes at their own rates, and `usage.inputTokens` still counts the whole prompt, cached or not;
- [ ] `on.spend` also gives `cacheReadTokens` and `cacheWriteTokens`, and an investigation's dollars by agent add up to the same total as its calls;
- [ ] Before a step, the estimate prices every token the call will read at the price of a cache write, the highest there is, whatever the last answer read from the cache;
- [ ] A step that finds nothing in the cache, after one that did, still fits in the dollars that were left;
- [ ] A run whose estimate doesn't fit in the dollars left still ends with `dollars`, without the call.

### Constraints

- The dollar limit must hold. A step that read from the cache doesn't mean that the next one will, so only what was spent is priced as cached, never what is about to be.
- `requestCost` in `src/lib/models.ts` already prices cache reads and writes: use it, don't change it. The rate of a write is private there, so get the price of an estimate from `requestCost` too.
- Three cases in `src/lib/agent.test.ts` have to change: the first call's estimate now uses the price of a cache write, so the one that counts a tool's description expects about 1.25 times as many tokens, and the 2 that compare what `spend` was given get the new counts.
- Keep the fields of `AgentResult.usage` and of an investigation's costs as they are.
- Keep the step, dollar and time limits, and run a step's tools one after another, as today.
- #230 does the same for the terminal chat, in other files.

### Related code and docs

Changes: `src/lib/agent.ts`, `src/lib/agent.test.ts`, `src/lib/investigate.ts`, `src/lib/investigate.test.ts`

- `src/lib/agent.ts:161-290` (the loop, `nextInput`) and `:345` (`outputBudget`)
- `src/lib/investigate.ts:249-253` and `:305-316` (`spend`), which must pass the new counts on
- `src/lib/chat.ts:53` (`cachedSystem`), the web chat's mark
- `src/lib/models.ts:47-73` (`requestCost`)
- `brain/architecture/decisions.md`, D8

### Test

First, in `src/lib/agent.test.ts`: with a model that reports cache reads on its second answer, the run's dollars equal the sum worked out by hand. Then: the marks on the first and third step; an estimate just under, at and just over the dollars left; a step with cache reads followed by one with none, which stays within the limit; and a run with no cached tokens. In `src/lib/investigate.test.ts`: the dollars of an investigation with cached reads.

## Cache the terminal chat's prompt and tools

Issue: #230 · Linear: WB-146

### Goal

The terminal chat stops paying the full price for the same prompt and tools on every round. The web chat marks its system prompt for Anthropic's cache, which covers the tools too, and the terminal chat doesn't. `/cost` has to count cached tokens as well, or its totals would be wrong: the API reports them apart from `input_tokens`, which is all it counts today.

### Acceptance criteria

- [ ] An Anthropic request with a system prompt marks it for the cache, on every round;
- [ ] One without a system prompt marks nothing, and works as today;
- [ ] Each round's usage counts the whole prompt in `inputTokens`, with what was read from the cache and written to it in `cacheReadTokens` and `cacheWriteTokens`;
- [ ] The usage of a reply that fails after it started counts them too;
- [ ] `/cost` prices cache reads and writes at their own rates, with no change to `src/lib/session.ts`, and its input tokens are the whole prompt;
- [ ] Traces keep recording the tokens as they do now;
- [ ] Requests to Qwen, and their usage, don't change.

### Constraints

- Make the 2 new counts optional in `Usage`, so nothing else that builds one has to change.
- `tokensOf` already adds the counts up for the traces: use it for the usage too, not a second sum.
- `requestCost` already prices them: don't change `src/lib/models.ts`.
- WB-121 changes `cli/commands.ts` at the same time: leave it alone.

### Related code and docs

Changes: `src/lib/providers.ts`, `src/lib/providers.test.ts`, `src/lib/session.test.ts`

- `src/lib/providers.ts:86` (`Usage`), `:133-190` (the request and its usage) and `:227` (`tokensOf`)
- `src/lib/session.ts` (`cost`), which gives each usage to `requestCost`
- `src/lib/chat.ts:53` (`cachedSystem`), the web chat's mark

### Test

First, in `src/lib/providers.test.ts`: the request's system prompt carries the mark, and a reply that reports 100 new, 400 read and 50 written tokens gives `inputTokens: 550`. Then in `src/lib/session.test.ts`: the dollars of a turn with those counts, worked out by hand. `pnpm test:live` covers the real cache: say that it wasn't run.

## Show Anthropic once in the terminal chat's /cost

Issue: new · Linear: WB-121

### Goal

The terminal chat's `/cost` shows Anthropic's spend on one line. Today `/reply` is counted under `anthropic` and everything else under `Anthropic`, so the same provider appears twice.

### Acceptance criteria

- [ ] After a message answered by Anthropic and a `/reply` in one session, `/cost` lists Anthropic once, or prints only the total when no other provider was used;
- [ ] That line adds up the tokens and dollars of both;
- [ ] The total's turns, tokens and dollars don't change;
- [ ] A session that also used Qwen still shows one line for each;
- [ ] `runPipelineReply` counts its models under Anthropic whatever provider the session is on;
- [ ] `/reply` on Qwen is still refused, as today.

### Constraints

- Count `/reply` under the name the provider gives itself, `Anthropic`, instead of matching names without their letter case.
- `/model anthropic` and the `--provider` flag keep their lowercase name.
- #230 changes `src/lib/providers.ts` at the same time: leave it alone.

### Related code and docs

Changes: `cli/commands.ts`, `cli/commands.test.ts`

- `cli/commands.ts:433-438`, where `/reply` is recorded, and `:278-288` (`cost`)
- `src/lib/providers.ts:121`, the provider's name
- `src/lib/session.ts` (`record`, `providers`)

### Test

First, in `cli/commands.test.ts`: a session with a turn on a provider called `Anthropic`, then a `/reply`, prints one line in `/cost`, with the sum. Then the case with a second provider, and `runPipelineReply` with a session on another provider.

## Load the code highlighter only when a reply needs it

Issue: #100

### Goal

The chat pages load the code highlighter only when a reply has a block of code. Today `/chat` and `/admin/assistant` ship `rehype-highlight` and its whole set of common languages in their first load, even when no reply has code.

### Acceptance criteria

- [ ] The first load of `/chat` no longer holds the highlighter, and the pull request gives the size of the page's JavaScript before and after, added up from the files a build makes for it;
- [ ] A reply with a fenced block, with ` ``` ` or `~~~`, loads it, and the block is highlighted as today;
- [ ] Until it has loaded, the reply shows whole, with its code unhighlighted and its Copy button, and never a blank or a spinner;
- [ ] If it can't be loaded, the reply stays readable that way;
- [ ] Links, images, raw HTML and inline code are treated the same before and after it loads: no image loads, and each link still shows where it goes;
- [ ] The research report on a request's page is still rendered on the server, highlighted, and ships no new JavaScript.

### Constraints

- Move what isn't highlighting to `src/components/plain-markdown.tsx`, and keep `ChatMarkdown` in `src/components/markdown.tsx` as that plus the highlighter. `src/components/message.tsx` then loads `ChatMarkdown` lazily, only for text that has a fence, and shows the plain one meanwhile.
- One set of components for both, so the rules on links and images can't drift apart.
- Don't change the languages, the colors or the dependencies.
- #99 stops highlighting again on every streamed chunk, later. Don't do it here.

### Related code and docs

Changes: `src/components/plain-markdown.tsx`, `src/components/markdown.tsx`, `src/components/markdown.test.tsx`, `src/components/message.tsx`, `src/components/message.test.tsx`

- `src/components/markdown.tsx`, `src/components/message.tsx:37`
- `src/components/request-research.tsx:67`, a Server Component that uses `ChatMarkdown`: leave it alone
- `node_modules/next/dist/docs/`, the guide on lazy loading

### Test

First, in `src/components/message.test.tsx`: a reply without a fence renders without loading `./markdown`, which the test replaces with one that records it. Then: with a fence, the plain text shows first and the highlighted one after; with a load that fails, the plain text stays. In `src/components/markdown.test.tsx`, run the cases on links, images and raw HTML against both components.
