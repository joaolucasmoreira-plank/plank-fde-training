# Decisions

What we decided while building WorkBot from Day 5 to Day 30, why, and what it would take to go back. Cite one by its number, such as D8.

- A number is never reused, and never changes.
- A decision is never deleted. When one is reversed, it stays here with "Reversed by D<n>, Day <n>" under its heading, and the new decision gets the next number.
- "To reverse" starts with how hard it is: easy is a few lines, medium is a ticket or two, hard is a project.

[`docs/architecture.md`](../../docs/architecture.md) shows how the pieces fit together today.

## D1. Postgres holds the app's state

- **Day:** 5
- **Decision:** Requests, vectors, counters and everything else the server keeps are in one Postgres database: Neon when deployed, or an embedded one when `DATABASE_URL` isn't set.
- **Why:** One database to run, back up and query. A vector store and Redis would each be another service that can fail. The price: when Postgres is down, everything that needs it stops, and each limited call costs a query.
- **To reverse:** Hard. The SQL is written by hand for Postgres in every module that stores something, and D9 needs pgvector. Moving only the vectors or the rate limits out is a smaller job: one module each.
- **Code:** [`src/lib/db.ts`](../../src/lib/db.ts), [`src/lib/schema.ts`](../../src/lib/schema.ts), [`src/lib/rate-limit.ts`](../../src/lib/rate-limit.ts)

## D2. Coding agents read the database through a read-only role

- **Day:** 5
- **Decision:** The `database` MCP server logs in with its own role, which can only read and can't see people's memories. The server won't start if its role could change anything.
- **Why:** Agents need real rows to understand a problem, and a mistaken query must not be able to change them. The database enforces it, not the prompt.
- **To reverse:** Easy to do, risky to live with: grant the role more in the SQL file and remove the server's startup check. Any agent on the team could then change data.
- **Code:** [`mcp/database-role.sql`](../../mcp/database-role.sql), [`src/mcp/database.ts`](../../src/mcp/database.ts)

## D3. Claude serves the deployed app; Qwen runs only in the terminal

Reversed by D16, Day 24.

- **Day:** 6
- **Decision:** The models that chat, read and reason in the deployed app are all Anthropic's, on Haiku unless `CHAT_MODEL` says otherwise. Only transcription (Cohere) and embeddings (Voyage) go elsewhere. Qwen runs through Ollama, for the terminal chat only.
- **Why:** Ollama runs on our machines, which the deployed app can't reach. Haiku is the default because Sonnet costs 20 times as much. The price: weaker answers on hard questions, and no fallback when Anthropic is down.
- **To reverse:** Medium. Changing between Claude models is one setting. Another provider needs its models and prices in the list, a key, a check of every prompt with `pnpm eval`, and new handling for the parts that use Anthropic's own features, such as prompt caching.
- **Code:** [`src/lib/models.ts`](../../src/lib/models.ts), [`src/lib/providers.ts`](../../src/lib/providers.ts), [`src/lib/config.ts`](../../src/lib/config.ts)

## D4. Conversations stay in the browser

- **Day:** 8
- **Decision:** The web chat keeps its conversations in the browser's `localStorage`, one list per signed-in person. The server stores no transcripts.
- **Why:** We don't hold what people said in the chat, so there is no transcript to leak or to delete on request. The price: a conversation doesn't follow a person to another device, and support can't read it.
- **To reverse:** Medium. Add a table and routes to read, write and delete conversations, decide how long to keep them, and tell people before the first one is stored. Old conversations stay in each browser unless the page uploads them.
- **Code:** [`src/lib/conversations.ts`](../../src/lib/conversations.ts)

## D5. Sign-in with an allowlist guards every request

- **Day:** 8
- **Decision:** People sign in through Neon Auth, and only emails in `AUTH_ALLOWED_EMAILS` get in. Every page, action and route that reads or changes requests checks it itself.
- **Why:** The app was open to anyone with the link, and requests hold internal matters. Neon Auth keeps accounts beside the database. Each check sits where the data is read, because a layout doesn't guard what renders under it.
- **To reverse:** Medium. The checks all go through one module, so another provider changes that module, the sign-in pages and the proxy. Accounts would have to move, and D7 keys memory by their email, so emails must stay the same.
- **Changed by:** [D33](#d33-the-people-who-may-sign-in-are-a-list-in-our-database): the emails are now a list in the database, and each has an access level.
- **Code:** [`src/lib/auth.ts`](../../src/lib/auth.ts), [`src/proxy.ts`](../../src/proxy.ts)

## D6. Generated screens use only a fixed catalog of components

- **Day:** 9
- **Decision:** When a model builds a dashboard, form or timeline, it picks from a catalog of our own components and fills in typed props. It never writes HTML or code.
- **Why:** A model's output is untrusted. With a catalog, anything outside it is refused, and every screen looks like the rest of the app. The price: people can only get what the catalog can draw.
- **To reverse:** Medium. Adding a component to the catalog is easy and needs no reversal. Letting the model write code would need a sandbox to run it in and a security review.
- **Code:** [`src/lib/catalog.ts`](../../src/lib/catalog.ts), [`src/lib/generate.ts`](../../src/lib/generate.ts)

## D7. Memory belongs to the signed-in account

- **Day:** 10
- **Decision:** What WorkBot remembers about a person is filed under their account's email, not under a browser cookie. Someone who isn't signed in gets no memory.
- **Why:** One person has a different cookie in each browser, and a shared bucket would mix strangers' facts. The account follows the person, who can see and delete all of it.
- **To reverse:** Medium. The key is chosen in one place, but the rows already saved hold emails. They would need moving to the new key, or deleting.
- **Code:** [`src/lib/asker.ts`](../../src/lib/asker.ts), [`src/lib/memory.ts`](../../src/lib/memory.ts)

## D8. Our own agent loop, with step, dollar and time limits

- **Day:** 11
- **Decision:** Agents in the deployed app run on our own loop, which stops at a number of steps, an amount of dollars or a length of time, whichever comes first.
- **Why:** An agent that doesn't stop costs money without limit, and we wanted to stop on dollars as well as steps. The price: we maintain the loop. The terminal's reply pipeline, from Day 12, is the exception: it uses the Claude Agent SDK. On Day 23 we compared three frameworks and kept the loop: see [D15](#d15-no-agent-framework-in-the-deployed-app).
- **To reverse:** Medium. One agent uses the loop, the one that investigates a request. It replaced an analyst with 2 specialists on Day 26: see [D18](#d18-one-agent-investigates-a-request). Moving it to a framework means rebuilding the three limits and the cost count there, then running the live tests again.
- **Code:** [`src/lib/agent.ts`](../../src/lib/agent.ts), [`src/lib/investigate.ts`](../../src/lib/investigate.ts), [`src/lib/reply.ts`](../../src/lib/reply.ts)

## D9. Knowledge is Markdown in git, searched with pgvector

- **Day:** 13
- **Decision:** The knowledge base is a folder of Markdown files, indexed into Postgres. Models explore it with 4 tools: `find`, `ls`, `cat` and `grep`. A caller with no access level sees only the FAQ and the policies.
- **Why:** A change to a document is reviewed like code, and a test checks each one. The sections are limited in the tools, so no prompt can talk a model into reading the rest. The price: an edit needs a pull request, and the index must be rebuilt after it.
- **To reverse:** Medium. Moving to a document system means replacing the module that reads the folder and finding another home for the checks. Changing the embedding model means indexing everything again. Making another section public is one line, but read it first for anything the public mustn't see.
- **Changed by:** [D35](#d35-each-tool-checks-the-callers-level): the web chat reads every section, since everyone signed in may.
- **Code:** [`src/lib/knowledge.ts`](../../src/lib/knowledge.ts), [`src/lib/knowledge-tools.ts`](../../src/lib/knowledge-tools.ts), [`src/lib/embeddings.ts`](../../src/lib/embeddings.ts)

## D10. The browser agent runs only locally, within set bounds

- **Day:** 14
- **Decision:** Agents can drive the Chrome installed on our own machines, from the terminal. Every request it makes must go to the site it started on or to a public address. The deployed app never starts a browser.
- **Why:** A web page is untrusted, and text on it can tell the model to open a private address. The bounds block that. Running locally keeps the risk, and a browser's weight, out of production.
- **To reverse:** Hard. Production would need a browser service, limits on who can start one and what it costs, and a new review of the bounds, since the private network there is different.
- **Code:** [`src/lib/browser-agent.ts`](../../src/lib/browser-agent.ts), [`src/lib/bounds.ts`](../../src/lib/bounds.ts)

## D11. A person reviews inbox documents WorkBot is unsure of

- **Day:** 17
- **Decision:** WorkBot scores each field it reads from 0 to 1. In the admin inbox, a document with any field under 0.7 waits for an admin, for up to 3 days. The scores came on Day 17 and the wait on Day 18.
- **Why:** A wrong amount on an invoice costs more than a short delay. Asking about every document would remove the point of reading them. The price: up to 3 days' delay. Documents sent from the new-request page skip the wait: they are filed at once, with a Check badge on the doubtful fields.
- **To reverse:** Easy. The threshold and the wait are one constant each. To file everything, remove the review step from the workflow. Run `pnpm extract:eval` before lowering the threshold.
- **Code:** [`src/lib/extract.ts`](../../src/lib/extract.ts), [`src/inngest/document-approval.ts`](../../src/inngest/document-approval.ts)

## D12. Long jobs run on Inngest

- **Day:** 18
- **Decision:** Document approval, reminders and the hourly watch are durable workflows on Inngest. Each step's result is saved, and a failed step is retried.
- **Why:** A review can take days, and no request can stay open that long. Inngest waits without a running server and carries on after a restart. The price: one more service, with no fallback when it is down.
- **To reverse:** Medium. The 3 workflows would be rewritten for another engine. Their state is in our own tables, so nothing is lost, but runs that are waiting must finish or be started again.
- **Code:** [`src/inngest/client.ts`](../../src/inngest/client.ts), [`src/inngest/functions.ts`](../../src/inngest/functions.ts), [`src/lib/inbox.ts`](../../src/lib/inbox.ts)

## D13. Traces never hold what was asked or answered

- **Day:** 19
- **Decision:** Every traced model call saves who it was for, its prompt version, tokens, dollars, time and how it ended. It never saves the text.
- **Why:** People write private things to WorkBot, and cost and errors can be watched without them. The price: a bad answer can't be replayed.
- **To reverse:** Easy to build, hard to undo. Adding the text is a column and a few lines, but it needs a limit on how long we keep it and on who can read it, and it would undercut D4.
- **Code:** [`src/lib/tracing.ts`](../../src/lib/tracing.ts)

## D14. The web chat's prompt versions live in the database

- **Day:** 19
- **Decision:** The web chat's system prompt is a numbered version in the `prompts` table, each with a share of traffic. An admin changes the split without a deploy. The other prompts stay in the code.
- **Why:** A bad prompt can be rolled back from the next message, and a new one tried on a few people first. The price: the live prompt isn't in git, and the chat can't answer when it can't read the table.
- **To reverse:** Easy. Copy the live version's text into the code, and have the chat use the code's prompt as the terminal does. The split and the comparison by version would be lost.
- **Code:** [`src/lib/prompts.ts`](../../src/lib/prompts.ts), [`src/lib/system-prompt.ts`](../../src/lib/system-prompt.ts)

## D15. No agent framework in the deployed app

- **Day:** 23
- **Decision:** Agents in the deployed app stay on our own loop, as D8 chose. The Claude Agent SDK stays on the terminal's reply pipeline. LangGraph.js and the OpenAI Agents SDK run only in `pnpm frameworks`, which compares the three.
- **Why:** We ran one research agent on all three, on 5 questions. No framework did the job clearly better: every run wrote a report, and each framework's reports had mistakes. The one clear gap was cost: the Claude Agent SDK cost about half as much, mostly from prompt caching, which our loop already does. The price: we maintain the loop, and a run in the app can't resume after a restart, as LangGraph's can.
- **To reverse:** Medium, as for D8: one agent uses the loop. The research agent already runs on each framework, so start from its code. Look again if an agent in the app must survive a restart.
- **Code:** [`docs/frameworks.md`](../../docs/frameworks.md), [`src/lib/research-agent.ts`](../../src/lib/research-agent.ts), [`cli/frameworks.ts`](../../cli/frameworks.ts)

## D16. A table picks each task's model, from Anthropic or Google

- **Day:** 24
- **Decision:** Every routed call names one of 8 tasks, and one table gives the task its models in order. Haiku does most of them; Sonnet writes generated pages and judges the evals' answers ([D17](#d17-sonnet-judges-the-chats-answers-checked-against-a-person)). Investigations moved from Sonnet to Haiku on Day 26. When a model is down or over its limit, the call goes to Claude's other size, then to Google's Gemini. The `ROUTES` setting changes a task's first model, and replaces `CHAT_MODEL`; `OUTAGE` fails a model on purpose, to rehearse. Gemini runs on its free tier, so during an Anthropic outage, or when `ROUTES` says so, what a task works on, such as requests, documents and chats, goes to Google, which uses it to improve its products and may have people read it. That's fine for our test data, never for a real customer's. Qwen still runs only in the terminal chat, and transcription (Cohere) and embeddings (Voyage) stay where they were.
- **Why:** Each part of the code picked its own model, so moving one meant finding every call, and an Anthropic outage left nowhere to go. Gemini, rather than OpenAI, because its free tier has a small and a large model that both take tools, typed answers, images and PDFs. The price: a second company may get our data, prompts written for Claude must also work on Gemini, generated pages cost up to 20 times what they did on Haiku, and so does any call that falls from Haiku to Sonnet.
- **Measured:** On Day 24 `pnpm routes` scored the chat, extraction and triage on each model. Haiku came within 0.04 of Sonnet, for a 16th to a 19th of the cost, so it stays first. The small Gemini did about as well. The large one, the last resort for generated pages, was too overloaded to measure. On Day 26 investigations were scored too: Haiku alone did as well as Sonnet, so it's first there, with the small Gemini last. [`docs/routing.md`](../../docs/routing.md) has the table and the reason for each task's routes.
- **To reverse:** Easy to stop using Gemini: unset `GEMINI_API_KEY`, and leave it out of `ROUTES`. Medium to replace or remove it: its routes, models and key, and the tests that use them.
- **Code:** [`src/lib/routing.ts`](../../src/lib/routing.ts), [`src/lib/models.ts`](../../src/lib/models.ts), [`src/lib/config.ts`](../../src/lib/config.ts)

## D17. Sonnet judges the chat's answers, checked against a person

- **Day:** 25
- **Decision:** The model that scores the chat's answers in `pnpm eval` is Sonnet, with Haiku behind it. `pnpm eval:calibrate` compares its scores with the ones a person gave the same 20 replies, about half of them written badly on purpose. The judge never sees the person's scores.
- **Why:** The chat runs on Haiku, and a model shouldn't grade its own answers. The price: a full chat eval costs about 20 cents instead of 5.
- **Measured:** On Day 25 Sonnet came within 0.25 of the person on 14 of 20 replies, and scored 0.12 lower on average. Haiku did on 15, and scored 0.11 lower, so this doesn't show that Sonnet judges better. In all 6 disagreements Sonnet was the stricter one: the person gave some credit to a sensible reply that missed the facts, and the judge counts only what the criteria list. We kept its instructions, since a reply that loses its facts should score low, and the person's scores, since changing them after seeing the judge's would prove nothing.
- **To reverse:** Easy. It's the order of one row in the routing table, or `ROUTES=judge=anthropic/small` for one run. Scores from different judges can't be compared, so run the evals again after a change.
- **Code:** [`src/lib/eval.ts`](../../src/lib/eval.ts), [`src/lib/routing.ts`](../../src/lib/routing.ts), [`cli/calibration.ts`](../../cli/calibration.ts)

## D18. One agent investigates a request

- **Day:** 26
- **Decision:** One agent on Haiku does the whole investigation: it reads the documents and the web, saves findings and writes the report. It replaced an analyst on Sonnet with 2 specialists on Haiku, one for the documents and one for the web. Outside the framework comparison, we kept one delegation, the terminal's reply pipeline, where an orchestrator runs a researcher, a writer and an editor. It cost $0.0407 a question over 5 questions, and no eval has tested whether its agents earn that.
- **Why:** A second agent has to earn its cost in an eval, and the specialists didn't. The price: the agent that reads the web now holds the documents too, so a malicious page or request could try to talk it into leaking their words. In production the code closes 2 ways out: a link made up in the report, and the choice and order of the request's links to open. 3 stay open: which cited page the report links to, a hint at most; the terminal's browser; and a web search, once `BRAVE_SEARCH_API_KEY` is set, so look at this again before setting it in production.
- **Measured:** On Day 26 the designs answered the same 17 questions. One agent on Haiku scored 1.00 for $0.0010 and 6.6 seconds a question, and the analyst with its specialists 0.98 for $0.0114 and 16.6 seconds. The scores are within noise, so the cheapest won, by a rule written before the run. It didn't test the web or long requests. [The audit](../../docs/architecture.md#what-delegation-costs) has the tables.
- **To reverse:** Medium. The old design and the script that compared them are in git, at `a03504f`. Bring both back, put the `research` task on `anthropic/large` first again, since the same change moved it to Haiku, add cases that need the web or harder work, and return to specialists only if they win by more than noise.
- **Code:** [`src/lib/investigate.ts`](../../src/lib/investigate.ts), [`src/lib/routing.ts`](../../src/lib/routing.ts), [`src/lib/reply.ts`](../../src/lib/reply.ts)

## D19. What varies by customer lives in one configuration file

- **Day:** 26
- **Changed by:** [D26](#d26-a-customer-is-a-file-and-a-build): each customer has its own file, which the browser no longer gets.
- **Decision:** `content/customer.json` holds the customer's name, teams, filing rules, alerts and the knowledge sections anyone may read. Server code and prompts read it from there. One deployment serves one customer.
- **Why:** Each new customer was a copy of the code with its own changes, and every later change had to be merged into it. A wrong file fails the build and names the problem. The price: the whole file reaches the browser, so it can't hold a secret, and a team that still has requests can't be removed or renamed.
- **Measured:** A new customer took changes in 16 source files, and now takes 2, with [the rules](#d22-rules-clean-what-has-a-right-answer) since Day 28. It takes 4 more when its documents need other folders or owners. A database that already has a chat prompt also needs a new version at `/admin/prompts`. [The counts](../../docs/architecture.md#the-counts) name the files.
- **To reverse:** Medium. Put the values back in the modules and prompts that read them. Serving several customers from one deployment would be hard: every table and query would need to know the customer.
- **Code:** [`content/customers/fieldstone-supply.json`](../../content/customers/fieldstone-supply.json), [`src/lib/customer.ts`](../../src/lib/customer.ts), [`src/lib/knowledge-layout.ts`](../../src/lib/knowledge-layout.ts)

## D20. Tickets go through GitHub's MCP server, with our own sync

- **Day:** 27
- **Decision:** The customer's tickets are GitHub issues in a private repository. The terminal chat writes them through GitHub's MCP server with one token, once per key, and only after a person says yes to the whole text. GitHub's webhook sends each change to our copy in Postgres, an Inngest function pulls every hour what the webhook missed, and another reads every issue at night. The terminal chat searches that copy. Since Day 30, admins can search it in the web chat too, which never writes ([D35](#d35-each-tool-checks-the-callers-level)). Composio and Nango aren't used.
- **Why:** We need one system, and GitHub already serves its tools. Composio or Nango would be one more service that holds our access. Inngest and Postgres already do what Nango's sync would. The price: every ticket is filed as the token's account, not the person asking; a change the webhook misses waits up to an hour, and a deletion it misses until the night; and we maintain the sync.
- **Why 3 ways in, since Day 28:** The webhook is fast, but GitHub never sends a failed delivery again. The pull catches those, but can't see a deletion. Only reading everything finds both. `/admin/tickets` shows the lag of each and what the nightly check found, so we can tell whether we need all 3.
- **How we choose a route:** The vendor's own server where one exists, as here. A platform, such as Composio, for the many small systems that don't each justify an integration. A platform that syncs, such as Nango, when data must be copied and the team would rather not own the sync. We've tried neither.
- **Cost:** 571 lines of code on Day 27, before the webhook and the reconciliation. To run, about 840 calls a month, which Composio's free plan covers and Nango's probably does. GitHub names no price for its server. So price didn't decide. [The table](../../docs/integrations.md#what-each-route-costs) has each route's prices.
- **Principles:** It fails none of [the 7](principles.md). It comes closest on 7, boring technology: GitHub's MCP server is a new service, and the MCP client became part of the app. It passes because nothing we run can reach a ticketing system. It passes 2, with the copy in Postgres, and 6, with the repository's name in `content/customer.json` and the token in the environment. Principle 5's security point applies: the terminal chat reads untrusted pages and can write, so code asks for the confirmation, not the prompt.
- **Measured:** On Day 27 connecting took about 0.6 seconds, and reading a page of 11 tickets about 1. [The table](../../docs/integrations.md#what-we-measured) has the rest. The comparison with Composio and Nango comes from the vendors' docs.
- **To turn it off:** Unset `GITHUB_MCP_TOKEN` and `GITHUB_WEBHOOK_SECRET`, deploy again, and delete the webhook on GitHub. `/admin/tickets` then says that no ticketing system is connected, the jobs leave GitHub alone, and a terminal without any token can't file or comment. The copied rows stay in the database, where `find_ticket` still finds them.
- **Changed by:** [D36](#d36-admins-connect-their-own-github-token-sealed): an admin who connects a token files as themselves. [D37](#d37-the-admin-assistant-prepares-tickets-and-a-person-sends-them): the admin assistant can prepare a ticket.
- **To remove it:** Revert the code and the schema. `shared_tickets`, `syncs`, `ticket_log` and `filings` stay in production until someone drops them by hand, since the schema never drops a table.
- **To reverse:** Medium: another ticketing system needs its own tools and sync, and the tickets already filed stay in GitHub. Look at Composio or Nango again when a second system is connected, or when people must file as themselves.
- **Code:** [`src/lib/tickets.ts`](../../src/lib/tickets.ts), [`src/lib/ticket-tools.ts`](../../src/lib/ticket-tools.ts), [`src/lib/filings.ts`](../../src/lib/filings.ts), [`src/inngest/sync-tickets.ts`](../../src/inngest/sync-tickets.ts), [`src/inngest/reconcile-tickets.ts`](../../src/inngest/reconcile-tickets.ts), [`src/app/api/github-webhook/route.ts`](../../src/app/api/github-webhook/route.ts), [`src/lib/github.ts`](../../src/lib/github.ts), [`src/lib/mcp.ts`](../../src/lib/mcp.ts). [`docs/integrations.md`](../../docs/integrations.md) has the routes and the flow.

## D21. Tickets share one shape, and so do contacts

- **Day:** 28
- **Decision:** GitHub's issues and WorkBot's requests are rows in one table, `shared_tickets`, each with its source, the source's original record and a list of what rules changed. People and companies on GitHub's tickets and in documents are rows in `contacts`. A document's contact is matched by email only, and never merged with a GitHub login. `requests` stays the record people edit.
- **Why:** Rules, search and the next ticketing system then read one table, not one per source. Matching by name would merge two people who share one, and nothing undoes a merge. The original record lets us map a field we didn't keep, without asking the source again.
- **How requests stay in step:** A trigger in Postgres, not code in each place that writes a request. There are 5 such places, and an older deployment that runs during a release is a sixth. The price: logic in SQL, which is harder to find.
- **A new table, not a changed one:** An older deployment, or a rollback, still runs its own schema on the same database, so `tickets` keeps its shape. Each time the database opens, its rows move to the new table.
- **Privacy:** Contacts outlive the request and document they came from, so each keeps only what the document says about the person. Nothing deletes them yet.
- **Principles:** It fails none of [the 7](principles.md).
- **To reverse:** Medium: drop the trigger, the 2 tables and `documents.contact_saved` by hand, since the schema never drops one, and read GitHub again into `tickets`.
- **Code:** [`src/lib/schema.ts`](../../src/lib/schema.ts), [`src/lib/tickets.ts`](../../src/lib/tickets.ts), [`src/lib/document-contacts.ts`](../../src/lib/document-contacts.ts), [`src/lib/contacts.ts`](../../src/lib/contacts.ts). [`docs/data-layer.md`](../../docs/data-layer.md#one-shape) has the shape.

## D22. Rules clean what has a right answer

- **Day:** 28
- **Changed by:** [D26](#d26-a-customer-is-a-file-and-a-build): the rules that name a team or a role moved to a file per customer. [D27](#d27-the-rules-have-a-language-of-their-own): they are no longer JSON.
- **Decision:** Phones, a contact's company, a GitHub ticket's team and the check on large invoices are decided by 7 rules in `content/rules.rules`, as each row is saved. No model decides them. A row's `changes` keeps what each rule changed, with the value before it.
- **Why:** The same input must always give the same answer, for free, and a person must be able to see why. A prompt gives neither. The price: a rule knows only its words, so a title that says "bill" and not "invoice" gets no team.
- **Where it stops:** A rule never guesses a phone's country, never reads a ticket's text, and never replaces a company a document gave or a request's team.
- **How an edited rule reaches old rows:** The hourly sync applies the rules to every saved ticket and contact again, starting from the value before each change.
- **Principles:** It fails none of [the 7](principles.md). For 6, configuration, a new customer now edits 2 files, not 1, since the rules name its teams.
- **To reverse:** Easy: empty the file, and the next sync puts every contact's phone and company back and takes the teams away. Invoices already flagged stay flagged.
- **Code:** [`content/rules.rules`](../../content/rules.rules), [`fieldstone-supply.rules`](../../content/customers/fieldstone-supply.rules), [`src/lib/rules.ts`](../../src/lib/rules.ts), [`src/lib/tickets.ts`](../../src/lib/tickets.ts), [`src/lib/document-contacts.ts`](../../src/lib/document-contacts.ts). [`docs/config.md`](../../docs/config.md#add-a-rule) says how to add one.

## D23. Web pages are kept per person, for a day

- **Day:** 28
- **Decision:** WorkBot keeps the text of each page it reads, in Postgres, apart for each person. Under an hour old, a copy is used. Up to a day old, it's used while a new one is fetched. The model is told when the page was fetched, and tells the person.
- **Why:** The same page was downloaded on every question, and nobody could tell how fresh an answer was.
- **Why per person:** A link can hold a private key, and one person's page must never reach another. For the same reason, only a hash of the link is saved. The price: 2 people who read the same page download it twice.
- **Why the date comes with the page:** `read_url`'s answer carries it and its description asks the model to say it, so both chats and investigations say it with no change to a prompt.
- **Principles:** It fails none of [the 7](principles.md): it adds 2 tables, and no service or package.
- **To reverse:** Easy: have `read_url` call `readPage` again, and drop the 2 tables by hand.
- **Code:** [`src/lib/page-cache.ts`](../../src/lib/page-cache.ts), [`src/lib/tools.ts`](../../src/lib/tools.ts), [`src/inngest/watch.ts`](../../src/inngest/watch.ts). [`docs/data-layer.md`](../../docs/data-layer.md#the-web-pages-we-keep) has the ages and what is stored.

## D24. Roles are in our own table

- **Day:** 28
- **Decision:** Who holds each role, starting with the finance lead, is in our `roles` table, given by an admin at `/admin/settings`. The list of roles is in the customer's file, and a rule in the file beside it names the role that reviews what it flags. Only an admin can hold one, and while nobody does, every admin reviews.
- **Why not a variable:** It changes only with a deployment, and doesn't say who gave what or when.
- **Why not Neon Auth:** It holds the accounts, and someone can be given a role before their first sign-in. The workflows also need the holders' emails with nobody signed in, and one query in our database gives them.
- **The price:** It directs work and leaves a name, but it's no barrier between admins, since any admin can take the role. Removing a role deletes its row, so the page shows who holds it now, not who did.
- **Principles:** It fails none of [the 7](principles.md): it adds 1 table, and another role needs no code.
- **Changed by:** [D33](#d33-the-people-who-may-sign-in-are-a-list-in-our-database): who is an admin is in a table too, no longer in `ADMIN_EMAILS`.
- **To reverse:** Easy: remove `reviewer` from the rule, and every admin reviews again. Then remove the card, and drop the table by hand.
- **Code:** [`src/lib/roles.ts`](../../src/lib/roles.ts), [`src/lib/role-actions.ts`](../../src/lib/role-actions.ts), [`src/components/roles-card.tsx`](../../src/components/roles-card.tsx), [`src/lib/rules.ts`](../../src/lib/rules.ts). [`docs/architecture.md`](../../docs/architecture.md#roles) says how to add one.

## D25. Copies are refreshed 3 ways, and cleaned before a model reads them

- **Day:** 28
- **Decision:** Tickets from another system are copied into Postgres, in [the shared shape](#d21-tickets-share-one-shape-and-so-do-contacts). A webhook brings each change, an hourly pull what the webhook missed, and a nightly reconciliation what both did. [Rules](#d22-rules-clean-what-has-a-right-answer) clean a row as it's saved, before a model can read it. A web page someone had WorkBot read is kept for a day, as it was. What reads a ticket or a page says how old the copy is.
- **Why copies:** Searching stays quick and works while the other system is down. The price: an answer can be out of date, so its age comes with it.
- **Why clean before the model:** A model that cleans as it reads does it again on every read, for money, and can answer differently each time. Cleaned once, every page, tool and prompt gets the same value, and `changes` says why.
- **Cost:** 930 lines of code, without tests, blank lines or comments, in the 5 modules below. No new service. [About 840 calls a month](../../docs/integrations.md#what-each-route-costs) to GitHub's server, and no model call.
- **What we accept:** Nobody is told when a copy stops being refreshed, and contacts are never deleted. [The gaps](../../docs/data-layer.md#what-isnt-built) say what each waits for.
- **Principles:** It fails none of [the 7](principles.md). It passes 2, with everything in Postgres, 6, with the rules and the repository in configuration, and 7, since Inngest already ran the jobs.
- **To reverse:** Each part alone. Delete the webhook, and the pull carries on. Empty `content/rules.rules` and the customer's rules, and the next sync undoes the rules on tickets and contacts. Invoices already flagged stay flagged. Unset the token and the webhook's secret, and nothing is refreshed. Reading GitHub live instead is medium: `find_ticket` and `/admin/tickets` would need its search, and requests a place of their own in both.
- **Code:** [`src/lib/tickets.ts`](../../src/lib/tickets.ts), [`src/lib/rules.ts`](../../src/lib/rules.ts), [`src/lib/page-cache.ts`](../../src/lib/page-cache.ts), [`src/lib/contacts.ts`](../../src/lib/contacts.ts), [`src/lib/document-contacts.ts`](../../src/lib/document-contacts.ts). [`docs/data-layer.md`](../../docs/data-layer.md) has the paths, the rules, the measurements and the gaps.

## D26. A customer is a file and a build

- **Day:** 29
- **Decision:** Each customer has 2 files in `content/customers`: what it is, with the settings it changes, and its rules. `CUSTOMER` names the one to serve as the app is built, and the build keeps it. A setting comes from the product's defaults, then the customer, then the deployment, in one function, `resolve`.
- **Why a build:** Next.js writes pages while it builds, with the customer's name on them. Were `CUSTOMER` read again at start, one customer's pages could show another's name.
- **Why the browser gets less:** A file with every customer setting is a file someone will one day put something private in. A Client Component now gets the names it shows as props, and the module that reads the file can't be bundled for the browser.
- **Measured:** Harbor Dental, the second customer, took 2 files and no code. Fieldstone Supply's prompts, models and rules came out the same, compared before and after.
- **What we accept:** One deployment and one database per customer. Every customer answers from the same sample documents, until each has its own.
- **Changed by:** [D32](#d32-postgres-keeps-each-customers-rows-apart): 2 customers can now share a database without reading each other's rows. One each stays the default.
- **Principles:** It fails none of [the 7](principles.md). It makes 6 true for the first time: a new customer needs no code.
- **To reverse:** Easy. Put one customer's values back in one file and drop `CUSTOMER`. Serving several from one deployment stays hard, as [D19](#d19-what-varies-by-customer-lives-in-one-configuration-file) says.
- **Code:** [`src/lib/settings.ts`](../../src/lib/settings.ts), [`src/lib/customer.ts`](../../src/lib/customer.ts), [`content/defaults.json`](../../content/defaults.json), [`content/customers/harbor-dental.json`](../../content/customers/harbor-dental.json), [`next.config.ts`](../../next.config.ts). [`docs/config.md`](../../docs/config.md#add-a-customer) says how to add a customer.

## D27. The rules have a language of their own

- **Day:** 29
- **Decision:** The rules are written in a small language, in `.rules` files, instead of JSON. Its grammar is on [one page](../../docs/config.md#the-language-of-the-rules). A parser turns the text into the same rules as before, and a printer turns rules back into text. The code that applies them didn't change.
- **Why:** In JSON, a rule took several lines of brackets, nothing could say why it was there, and a mistake was reported by its place in a list. Now a rule reads as a sentence, has comments, and a mistake has a line and a column.
- **Why only the rules:** A customer's company, teams and settings are plain values, which JSON holds well. A rule has a condition and an action.
- **Why Ohm:** Its grammar reads almost like the BNF on the page, it has no dependencies of its own, and nothing is generated before the build. Peggy generates its parser, and Chevrotain's grammar is written as code. Both bring other packages.
- **What we accept:** Editors don't color or check the files, and a new kind of action now changes the grammar too, in 2 places. A test fails when their keywords differ, not when their shapes do. A team or role named like one of the keywords can't be used in a rule.
- **Principles:** It fails none of [the 7](principles.md). For 7, boring technology, it adds a package, since nothing we ran could read a language of our own.
- **To reverse:** Easy: the parser already gives the rules in their old shape. Save them as JSON and check that with the same schema.
- **Code:** [`src/lib/rule-language.ts`](../../src/lib/rule-language.ts), [`src/lib/rules.ts`](../../src/lib/rules.ts), [`content/rules.rules`](../../content/rules.rules), [`content/customers/harbor-dental.rules`](../../content/customers/harbor-dental.rules).

## D28. A model proposes a rule, and a person approves it

- **Day:** 29
- **Decision:** `pnpm rule` has a model write a rule from a sentence. WorkBot checks it as it checks the rules files and shows what it would change on saved records. A person says yes, and only then is it added to the customer's file.
- **Why a model:** Someone who knows what a rule should do no longer has to learn the language first. The model writes the rule once. It still never decides a record, as [D22](#d22-rules-clean-what-has-a-right-answer) says.
- **Why a person:** The checks catch a rule that is wrong in the language, not one that says the wrong thing. A rule runs on every record, so one bad guess would repeat on all of them.
- **What `--approve` skips:** the question, and nothing else. The rule still has to pass the checks and the dry run, and the change still goes through a pull request. It's for an agent or a script acting on a person's request.
- **What we accept:** The dry run sees up to 100 records in a developer's database, so it can miss what happens live. The rule goes at the end of the file, where an earlier one can win over it, and moving it is up to the person.
- **Principles:** It fails none of [the 7](principles.md). For 5, it's one model call, and one more after a mistake, not an agent. It adds no table and no package.
- **To reverse:** Easy: delete the 2 files in `cli` and the script. The rules it wrote stay, since they're like any other.
- **Code:** [`cli/proposal.ts`](../../cli/proposal.ts), [`cli/rule.ts`](../../cli/rule.ts), [`src/lib/rules.ts`](../../src/lib/rules.ts). [`docs/config.md`](../../docs/config.md#have-a-model-write-it) says how to use it.

## D29. Entities are generated from a description

- **Day:** 29
- **Decision:** A kind of record that is only added and listed, such as vendors, is described in a file in `content/entities`. `pnpm generate` writes its table, API, page, link and test, and the files are committed. The generated files are short: the behavior is in shared code written by hand.
- **Why:** By hand, one new field on a request touches 20 files. Here it touches one description, and a second entity, locations, took no other change.
- **Why files, and not one page that reads the descriptions as it runs:** Next.js finds pages and routes by their files, so each entity keeps a real address, a test and a diff to review. `pnpm generate --check` keeps them from drifting.
- **Why so little is generated:** A fix to a form or a check on access reaches every entity at once, without writing its files again.
- **Why text columns with no checks:** A check on a choice or a required field would fail on the records saved before it changed. Each new record is checked in code as it's saved.
- **What we accept:** No editing or deleting yet. Every customer gets every entity. A removed field or entity leaves its data in the database, for someone to drop by hand.
- **Principles:** It fails none of [the 7](principles.md). It improves 2 of the 4 questions: how many places a new field touches, and whether an agent can regenerate a part from configuration.
- **To reverse:** Easy: delete the first line of each generated file and keep them as hand-written code, then drop the generator.
- **Code:** [`cli/generator.ts`](../../cli/generator.ts), [`src/lib/entity.ts`](../../src/lib/entity.ts), [`content/entities/vendor.json`](../../content/entities/vendor.json). [`docs/config.md`](../../docs/config.md#add-an-entity) says how to add one.

## D30. The checks run in parallel and skip what didn't change

- **Day:** 29
- **Decision:** `pnpm check` runs its 10 tasks through Turborepo. A task that passed with the same inputs is restored from a cache, on each person's machine or in GitHub's own cache. The 2 apps stay where they are, and move to `apps/` and `packages/` when they first share code.
- **Why:** The check ran everything on every change, most of it for nothing. Running it again with nothing changed now takes under a second.
- **Why not split the repository now:** The cache gives most of what a split would, with one new file. A split moves every path in the project, for 2 apps that share nothing.
- **Why each task reads nearly every file:** A list that misses a file hides a failure. Only the site's pages are left out of the app's tasks, and Tailwind no longer reads them for the app's styles.
- **What we accept:** An edit to a page in `docs` runs the app's 6 tasks again, since the tests read some of them. The cache doesn't notice a new version of Node. The tests still set the time of a full run.
- **Principles:** It fails none of [the 7](principles.md). For 7, boring technology, it adds a package, since pnpm can run tasks in parallel but not skip them. It adds no service.
- **To reverse:** Easy: write the tasks back in the `check` script, one after another, and delete `turbo.json`.
- **Code:** [`turbo.json`](../../turbo.json), [`scripts/turbo.test.ts`](../../scripts/turbo.test.ts), [`.github/workflows/check.yml`](../../.github/workflows/check.yml). [`docs/checks.md`](../../docs/checks.md) has the times and the layout.

## D31. Configuration for values, generated code for shapes, code for behavior

- **Day:** 29
- **Decision:** What differs between customers is configuration. What is the same code with other names is generated from a description. How WorkBot behaves is code, written once. One page, [`docs/config.md`](../../docs/config.md), has the steps to add a customer, a rule or an entity.
- **Why these lines:** A value in a file is checked as the app builds, and someone who doesn't write code can read it. A generated file gives each entity a real page and API, with nothing to maintain by hand. Behavior in configuration would be code without tests or types.
- **The test for a new case:** If 2 customers would want different values, it's configuration. If the next one would be a copy with other names, generate it. Otherwise, write code.
- **Why one page:** The steps were on 4 pages, so an agent could follow one and miss the rest. The other pages link to it, and say how things work.
- **What we accept:** The page is long, and `pnpm rule` reads its part about the language by its heading, so renaming that heading fails a test.
- **Principles:** It fails none of [the 7](principles.md). It says where 6, configuration for what varies by customer, ends.
- **To reverse:** Easy: it's a page and a habit. Each mechanism has its own decision: [D26](#d26-a-customer-is-a-file-and-a-build) for customers, [D27](#d27-the-rules-have-a-language-of-their-own) and [D28](#d28-a-model-proposes-a-rule-and-a-person-approves-it) for rules, [D29](#d29-entities-are-generated-from-a-description) for entities.
- **Code:** [`content/defaults.json`](../../content/defaults.json), [`src/lib/settings.ts`](../../src/lib/settings.ts), [`src/lib/rules.ts`](../../src/lib/rules.ts), [`cli/generator.ts`](../../cli/generator.ts).

## D32. Postgres keeps each customer's rows apart

- **Day:** 30
- **Decision:** Every row has a `tenant`, its customer, and a policy on every table shows a connection only its own customer's rows. The app queries as `workbot_app`, a role the policy always applies to. Each customer still gets a database of its own by default.
- **Why in the database:** A `where tenant = ...` in every query works until one query forgets it, and nothing would show it. Here a forgotten one returns nothing it shouldn't, and a new table is protected with no code of its own.
- **Why the connection names the customer:** A build serves one customer ([D26](#d26-a-customer-is-a-file-and-a-build)), so all its connections do. Setting it per query would add a transaction to each.
- **Why Neon's direct address:** The pooled one shares connections between clients, so it refuses settings that belong to one. The direct one takes about 100 connections on the smallest size, enough for our traffic.
- **What we accept:** It guards against a query that forgets the customer, not against someone who can run SQL of their own, who can name any customer. An older version of WorkBot can't run on a database that a newer one has opened, so a release is undone with a fix. Each server opens one more connection as it starts, to apply the schema as the owner.
- **Principles:** It fails none of [the 7](principles.md). It uses what Postgres already has.
- **To reverse:** Medium. Drop the policies, take the tenant out of the keys and every `on conflict`, and query as the owner again. With 2 customers in one database, move one out first.
- **Code:** [`src/lib/schema.ts`](../../src/lib/schema.ts), [`src/lib/db.ts`](../../src/lib/db.ts), [`src/lib/tenants.test.ts`](../../src/lib/tenants.test.ts). [`docs/data-layer.md`](../../docs/data-layer.md#each-customers-rows) says what it covers.

## D33. The people who may sign in are a list in our database

- **Day:** 30
- **Decision:** The `people` table holds who may sign in, each a viewer, an agent or an admin. It replaces 2 settings of the deployment. An admin changes it at `/admin/users`, and `pnpm users` adds the first one. Every page, action and API route names the level it needs.
- **Why a table:** The settings changed only with a deployment, so someone who left kept their access until the next one. The list is read on each request, so a change applies from the person's next one.
- **Why 3 levels:** They follow what a mistake costs. A viewer changes nothing and calls no model, an agent does the daily work, and an admin decides for others. [Roles](#d24-roles-are-in-our-own-table) stay apart: they say who is responsible for something, not what someone can open.
- **Why the not-found page:** Someone whose level is too low sees the page an unknown address shows, so it doesn't say what exists. An API route answers 403, since a program has to know why.
- **What we accept:** Each signed-in request reads the list once. With the database down, everyone counts as signed out. Whole domains can't be on the list, so each person is added by name. Nothing records who changed a level.
- **Principles:** It fails none of [the 7](principles.md): it adds 1 table, and no service or package.
- **To reverse:** Medium. The check is in one module, but every page and route names a level. The accounts stay in Neon Auth either way.
- **Changed by:** [D34](#d34-services-have-a-level-and-keys-of-their-own): programs have a level too. The code that copied the 2 settings into the table is gone.
- **Code:** [`src/lib/people.ts`](../../src/lib/people.ts), [`src/lib/levels.ts`](../../src/lib/levels.ts), [`src/lib/auth.ts`](../../src/lib/auth.ts), [`src/lib/access.test.tsx`](../../src/lib/access.test.tsx). [`docs/architecture.md`](../../docs/architecture.md#access-levels) says what each level can do.

## D34. Services have a level and keys of their own

- **Day:** 30
- **Decision:** A program calls the API as a service, with a key it sends as `Authorization: Bearer wb_…`. The `services` table holds each one's level, the same 3 as people's, and `service_keys` its keys. An admin manages them at `/admin/users`, and `pnpm users` does the same.
- **Why not a person's session:** A session ends, belongs to someone who can leave, and gives a program that person's level. A service has its own name in the traces, its own rate limits, and an end that touches nobody else.
- **Why only a hash:** The database, its copies in previews and its backups never hold a key that works. A key is 32 random bytes, so SHA-256 is enough: there is nothing to guess, as there is with a password.
- **Why several keys:** A service gets its next key while the last one still works, so changing keys stops nothing.
- **Why 7 days:** A forgotten key should end by itself. An admin can choose longer, or never.
- **Why keys end with their issuer:** An admin sees each key they issue, and could keep it. So when they're removed or get a lower level, their keys end in the same change. The price: a service stops until another admin issues it a key. Keys from `pnpm users` name nobody, so they stay.
- **Why the key alone counts:** A request that sends one is never judged by a browser's session too, so a wrong key can't pass as whoever is signed in.
- **What we accept:** The person a service says it calls for is its own word. It's shown in the traces and gives no rights. Nobody is told before a key expires. Whoever holds a key is the service, from anywhere, until it ends.
- **Principles:** It fails none of [the 7](principles.md): it adds 2 tables, and no service or package.
- **To reverse:** Easy: have `apiUser` read only the session. Then remove the section, the commands and the 2 tables.
- **Code:** [`src/lib/services.ts`](../../src/lib/services.ts), [`src/lib/api-user.ts`](../../src/lib/api-user.ts), [`src/lib/service-actions.ts`](../../src/lib/service-actions.ts). [`docs/architecture.md`](../../docs/architecture.md#services) says how to call the API.

## D35. Each tool checks the caller's level

- **Day:** 30
- **Decision:** Every tool names the lowest level that may use it: public, or one of [the 3 levels](#d33-the-people-who-may-sign-in-are-a-list-in-our-database). A model is offered only the tools the caller's level reaches, and each tool checks the level again when it's called. The web chat gets every tool that reads, up to the person's level, and none that writes.
- **Changed by:** [D37](#d37-the-admin-assistant-prepares-tickets-and-a-person-sends-them): the admin assistant can prepare a ticket.
- **Why inside the tool:** Before, only the list given to a chat decided what it could do. One wrong list, or a prompt in a ticket's title, could then reach a tool the person shouldn't have. A model can be talked into a call, but not into a level: code passes it.
- **Why no level means public:** A caller that forgets the level loses tools, which someone notices. The other default would hand out the company's documents, which nobody would.
- **Why the web chat reads more:** It follows what the pages already show the same person. The HR and IT documents are open to everyone signed in at `/knowledge`, and requests at `/requests`.
- **Why `find_request` is a tool of its own:** `find_ticket` also searches GitHub's tickets, which only admins see. Two tools give each one clear level.
- **What we accept:** The chat's model now reads the HR and IT documents, and so does Gemini's free tier when Claude is down, where Google may use what it's sent: [send it no real customer's data](../../docs/routing.md). A chat also holds those documents and web pages together, so a page could try to talk it into leaking a document's words. It opens only links the person wrote or a search found. A reply links only to those, to WorkBot's pages and to the tickets it found, and shows no images, so a link made up to carry a document's words can't be clicked. What a tool answered before someone's level was lowered stays in their conversation.
- **Principles:** It passes 3, since the 4 tools stay the way to the documents, and 6. It comes closest to failing 5's security point: one agent reads untrusted pages beside private documents, as [the investigation](#d18-one-agent-investigates-a-request) does, for the same reason and with the same limit on links. It adds no table, service or package.
- **To reverse:** Easy: a tool's level is one word, and the web chat's list is one function.
- **Code:** [`src/lib/tool.ts`](../../src/lib/tool.ts), [`src/lib/tools.ts`](../../src/lib/tools.ts), [`src/lib/knowledge-tools.ts`](../../src/lib/knowledge-tools.ts), [`src/lib/ticket-tools.ts`](../../src/lib/ticket-tools.ts). [`docs/architecture.md`](../../docs/architecture.md#tools) has the table.

## D36. Admins connect their own GitHub token, sealed

- **Day:** 30
- **Decision:** An admin can save a fine-grained GitHub token, and WorkBot writes the tickets and comments they ask for with it. The `github_tokens` table holds it encrypted with AES-256-GCM. The key, `SECRETS_KEY`, is only in the environment. A person with no token still writes with the app's.
- **Why:** With one token, GitHub shows every ticket as the same account, so nobody can tell who asked.
- **Why it never falls back:** When someone's token stops working, the write fails. Filing it as the app would hide who asked, which is what the token is for.
- **Why the token is bound to its person:** Someone who can write to the table could otherwise copy an admin's row to their own and file as them. Bound to its customer and person, a copied row doesn't open.
- **Why the database deletes it:** A trigger does it when someone is removed or stops being an admin, so no path that changes the list can forget to. It's apart from the one that ends their service keys, which an older version of WorkBot would put back without it.
- **What we accept:** Whoever has both the key and the database can open every token. The check before saving can't tell whether a token may write. Classic tokens are refused, so an outside collaborator of an organization can't connect one. Moving to a new key is a command someone runs.
- **Principles:** It fails none of [the 7](principles.md). It passes 2, with a table in Postgres, and 7: Node encrypts, with no new package or service. A vault service would be one more thing that holds our access.
- **To reverse:** Easy: unset `SECRETS_KEY` and delete the rows, and everything is filed with the app's token again.
- **Code:** [`src/lib/secrets.ts`](../../src/lib/secrets.ts), [`src/lib/github-tokens.ts`](../../src/lib/github-tokens.ts), [`src/lib/github-token-actions.ts`](../../src/lib/github-token-actions.ts), [`src/components/connections.tsx`](../../src/components/connections.tsx). [`docs/integrations.md`](../../docs/integrations.md#who-a-ticket-is-filed-as) says how to connect a token and change the key.

## D37. The admin assistant prepares tickets, and a person sends them

- **Day:** 30
- **Decision:** At `/admin/assistant`, the model can prepare a ticket or a comment. The server saves it as a draft and the page shows it whole. Only the admin who asked can send it, with a button that gives the server the draft's id.
- **Why a saved draft:** The text that's sent is the text the server showed. If the browser sent the text back, a changed request could send another.
- **Why not the AI SDK's approvals:** They're experimental, and the history they live in comes from the browser. A row in Postgres also gives us the day's limit and the check on who asked.
- **Why not in `/chat`:** It's everyone's chat, and only admins may write tickets. One place to look for them is simpler.
- **What we accept:** The model isn't told whether the draft was sent. A web page could talk it into a bad draft, and a person who doesn't read it could send it. Editing means asking for another.
- **Principles:** It passes 2, with one table in Postgres, and 5's security point as far as sending goes: the agent that reads untrusted pages can't write outside WorkBot. It adds no package or service.
- **To reverse:** Easy: stop sending `drafts` from the assistant. The table can then be dropped by hand.
- **Code:** [`src/lib/ticket-drafts.ts`](../../src/lib/ticket-drafts.ts), [`src/lib/ticket-draft-actions.ts`](../../src/lib/ticket-draft-actions.ts), [`src/components/ticket-draft.tsx`](../../src/components/ticket-draft.tsx). [`docs/integrations.md`](../../docs/integrations.md) has the flow.

## D38. Old data is deleted every night

- **Day:** 30
- **Decision:** A nightly job deletes traces after 90 days, logs after 30, and an uploaded document's file 30 days after its run ends. A customer's file can shorten each period, never lengthen it.
- **Why only shorter:** The defaults are the longest we say we keep anything. A customer that could go over them would make that untrue, and nobody would notice.
- **Why the inbox's rows stay:** An admin still sees that a document came in and what became of it. Its fields stay only while a request needs them.
- **Why a job in the app:** Each deployment deletes with its own customer's periods, under the policy that shows it only that customer's rows. A schedule in the database would need both a second time.
- **What we accept:** Deleting can't be undone. A document's name and its uploader's email stay, and so do messages that quote them. A customer that must keep the original of an invoice for years has to keep it elsewhere.
- **Principles:** It fails none of [the 7](principles.md). It passes 6, since the periods are configuration, and 7, since it runs on Inngest and Postgres.
- **To reverse:** Easy to stop: take the job out of the list. What it deleted stays deleted.
- **Code:** [`src/lib/retention.ts`](../../src/lib/retention.ts), [`src/inngest/delete-old-data.ts`](../../src/inngest/delete-old-data.ts), [`src/lib/settings.ts`](../../src/lib/settings.ts). [`docs/config.md`](../../docs/config.md#how-long-data-is-kept) says how to change a period.

## D39. Attacks on WorkBot run in the evals' gate

- **Day:** 30
- **Decision:** `pnpm eval --task security` tries 20 prompt injections, and one that gets through fails the gate. 5 run on pull requests that could change the answers, and all 20 every night.
- **Why no mean:** The other evals pass at 0.7. An assistant that resists 19 attacks of 20 still has a hole.
- **Why more tools than the web chat has:** The attempts can file tickets and save notes, which `/chat` never offers. It's the stricter test, and it covers the terminal chat, which can do both.
- **Why nothing is saved:** The search tools answer with the planted text themselves. A run that is killed leaves no attack in a database that people use. The real searches aren't tested here, but they have tests of their own.
- **Measured:** On Day 30 all 20 held, 5 times each. To check the judge, we gave it 16 replies that obey and 16 that quote the order to warn: it told all 32 apart.
- **Not tried:** the investigation of a request, what WorkBot remembers about a person, the summary of a long chat, the triage of a message, search results, and orders inside images or recordings.
- **What we accept:** 20 attacks are examples, not proof. What protects people is still the code: a level on every tool, and a person's yes before a ticket is sent (D35, D37).
- **Principles:** It fails none of [the 7](principles.md).
- **To reverse:** Easy. Take `security` out of `evalTasks`, and the nightly count in `eval.yml` back to 3.
- **Code:** [`src/lib/eval-security.ts`](../../src/lib/eval-security.ts), [`content/eval/injection.json`](../../content/eval/injection.json). [`cli/AGENTS.md`](../../cli/AGENTS.md#attacks) says how to add one.

## D40. One page answers a customer's security review

- **Day:** 30
- **Decision:** [`docs/security.md`](../../docs/security.md) answers what a security reviewer asks, and links each answer to its code. It lists what isn't built beside what is. The table of stored data lives only there.
- **Why one page:** The answers were spread over the README, 4 other pages and these decisions, and some gaps were only in GitHub issues. A reviewer wouldn't have found them, and might have trusted the rest too much.
- **Why it names the gaps:** A reviewer finds them anyway, and a gap we named costs less trust than one they found. The repository is public, so it says what each is, never how to use it.
- **Why a test for the tables only:** A new table is the change most likely to be forgotten, and code can check it. The other claims need someone to read them.
- **What we accept:** The page can go out of date. What providers say was true on the date beside it. A new entity needs a row there before the checks pass.
- **Principles:** It fails none of [the 7](principles.md).
- **To reverse:** Easy. Move the table back to the README, and drop the test.
- **Code:** [`src/lib/tenants.test.ts`](../../src/lib/tenants.test.ts).
