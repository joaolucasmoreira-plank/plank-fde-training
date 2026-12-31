# WorkBot's architecture

WorkBot takes a company's work requests from people, documents and calls, and answers questions about its policies. This document is for the engineer who changes it next. [`AGENTS.md`](../AGENTS.md) holds the detailed map and the code's rules, and [the security page](security.md) what a customer's security reviewer asks.

## System

```mermaid
flowchart LR
  subgraph Entry["Entry points"]
    Web["Web app<br/>chat, voice, requests, admin"]
    API["API<br/>/api/*"]
    CLI["Terminal<br/>pnpm chat and tools"]
    Site["Public site<br/>site/, one static page"]
    Agents["Coding CLIs<br/>Claude Code, Codex, OpenCode"]
  end

  subgraph App["WorkBot app: Next.js on Vercel"]
    Routes["Pages, Server Actions<br/>and route handlers"]
    Config["Configuration<br/>defaults.json, content/customers,<br/>rules.rules, prompt versions,<br/>content/knowledge"]
    Lib["src/lib<br/>agents, tools, extraction,<br/>queries, tracing"]
    Steps["/api/inngest<br/>workflow steps"]
  end

  Engine["Workflow engine and queue<br/>Inngest: document-approval,<br/>reminders, sync-tickets,<br/>reconcile-tickets,<br/>delete-old-data, watch"]
  DB[("Postgres + pgvector<br/>Neon: 24 tables")]
  MCP["MCP servers<br/>database, posthog"]

  subgraph Models["Models"]
    Claude["Claude Haiku and Sonnet<br/>Anthropic API"]
    Gemini["Gemini Flash-Lite and Flash<br/>Gemini API"]
    Qwen["Qwen on Ollama"]
  end

  subgraph Outside["Outside services"]
    Auth["Neon Auth<br/>sign-in"]
    Voyage["Voyage<br/>embeddings"]
    Cohere["Cohere<br/>transcription"]
    PostHog["PostHog<br/>analytics"]
    GitHub["GitHub<br/>the customer's tickets,<br/>nightly eval runs"]
    Pages["Public web pages"]
  end

  Web --> Routes
  API --> Routes
  Routes --> Lib
  Config --> Lib
  Routes -- "sends events" --> Engine
  Engine -- "runs steps" --> Steps
  Steps --> Lib
  Lib --> DB
  Lib --> Claude
  Lib -. "when Claude is down,<br/>or ROUTES says so" .-> Gemini
  Lib --> Auth
  Lib --> Voyage
  Lib --> Cohere
  Lib --> PostHog
  Lib --> GitHub
  GitHub -- "each ticket change" --> Routes
  Lib --> Pages
  CLI -- "runs the same modules" --> Lib
  CLI -.-> Qwen
  Agents --> MCP
  MCP -- "read-only" --> DB
  MCP --> PostHog

  classDef local stroke-dasharray: 5 5
  classDef unshipped stroke-dasharray: 2 4,stroke-width:3px
  class CLI,Agents,MCP,Qwen local
  class Site unshipped
```

- **Solid border:** deployed, or a service the deployed app calls.
- **Dashed border:** only on an engineer's machine. The terminal runs the same modules as the app, and so do the browser agent and the framework comparison, which only it starts.
- **Thick dotted border:** built and checked in CI, but not deployed. That is the public site, which shares nothing with the app, so no arrow reaches it.

Of the customer's own systems, the app reads one, GitHub's tickets, into a copy that `/admin/tickets` shows. GitHub sends each change to `/api/github-webhook`; every hour `sync-tickets` pulls what changed, through GitHub's MCP server; and every night `reconcile-tickets` reads every issue. The admin assistant and the terminal chat (`pnpm chat`) write to that one, and nothing writes to another. `find_ticket` and `find_contact` search Postgres, for admins in either chat. `file_ticket` and `comment_on_ticket`, which `/chat` never has, write to GitHub after a person says yes. [Integrations](integrations.md) has the route chosen for each system, what ticketing costs, and the ticket flow. [The data layer](data-layer.md) has how the copy stays fresh and what we measured.

## Agents

An agent here is a model that chooses its next step, or a chain of model calls that does one job.

| Agent                     | Pattern                                                            | Model                                       | Tools                                                                                                                                                                                                                                                                                             | A run ends                                                         |
| ------------------------- | ------------------------------------------------------------------ | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Web chat                  | One agent with a tool loop                                         | `chat`: Haiku                               | `find`, `ls`, `cat` and `grep` over all 5 sections, a calculator, `read_url`, `find_request`, `web_search` with a Brave key (none is set today), and for an admin `find_ticket` and `find_contact`. At `/admin/assistant`, also `file_ticket` and `comment_on_ticket`, which only prepare a draft | When it answers, or after 8 steps                                  |
| Investigation             | Tool loop                                                          | `research`: Haiku                           | The first 4 above, `save_finding` and `write_report`. With a link in the question or a Brave key (none is set today): `read_url`, `web_search` with the key, and in the terminal the browser agent                                                                                                | At the report, 15 steps, $0.50 or 5 minutes (4 on the page)        |
| Browser agent (terminal)  | Loop of one screenshot, one action                                 | Haiku                                       | Click, type, press, scroll, go to a page, wait                                                                                                                                                                                                                                                    | At `done`, `give_up`, 10 steps by default or 5 minutes             |
| Research chain (terminal) | Fixed chain: plan, gather, notes, answer                           | Haiku plans; Sonnet takes notes and answers | None: code gathers the sources                                                                                                                                                                                                                                                                    | After its fourth step                                              |
| Reply pipeline (terminal) | Claude Agent SDK orchestrator over a researcher, writer and editor | Haiku researches; Sonnet does the rest      | Knowledge search and the 3 subagents                                                                                                                                                                                                                                                              | On approval, after 2 revisions, or at 30 turns, $0.50 or 5 minutes |

Each pattern has the fewest moving parts its task allows. A chat question needs an unknown number of lookups, so one loop is enough. An investigation is one loop too: [specialists of its own didn't score better](#what-delegation-costs), and cost 11 times as much. A web page with no API can only be seen, one screenshot at a time. The research chain's steps never change, so code orders them. A customer reply needs a second reader, so an editor may send it back twice, and code, not the prompt, refuses a reply without citations or approval.

**One research agent for three frameworks** is defined in `src/lib/research-agent.ts`, and runs on each with `pnpm frameworks`. It is there to compare LangGraph.js, the Claude Agent SDK and the OpenAI Agents SDK, so everything but the framework is shared: Haiku, one prompt, 12 model calls at most, 4 tools, 5 questions with the documents that answer them, and one result. Its tools are `search`, which matches words only, `read_url`, which reads only `knowledge://section/slug` addresses, `save_finding`, which refuses a source the run didn't read, and `write_report`. They write to a notebook made for each run, which also logs every call that reaches a tool; a call the framework refuses itself, such as one to a tool that doesn't exist, is for that framework's code to add. Each model call is priced on its own, and a model with no listed price is refused.

`src/lib/research-langgraph.ts` is that agent as a LangGraph.js graph of 4 steps: `plan` lists what to look up, `research` and `tools` take turns until the model asks for no more tools or one call is left, and `write` spends that call on the report. The 12 calls cover all of it: 1 to plan, up to 10 to research and 1 to write. Each step returns only what it adds, and a reducer per field merges it into the state: new messages and usage are appended, time is summed. LangGraph saves the state after each step, before the next one starts, so a killed run loses only the step it was in. It saves to LangGraph's own tables, in the Postgres schema `langgraph`, which nothing clears, or to memory without Postgres. A run holds a Postgres lock on its thread, so two processes never continue the same one and pay twice. Claude is called through the AI SDK, not LangChain's client, so the calls show on `/admin/traces`. Every request carries the same 4 tools, since Claude's API refuses its own earlier thinking when the tools change; the tool choice says which ones a step may call, and a `write_report` before `write` is refused.

`src/lib/research-claude.ts` is the agent on the Claude Agent SDK: one agent, whose loop the SDK runs in a separate Claude Code process. The code around it serves the 4 tools, turns off everything the SDK would add from this machine that can be turned off, and counts each model call from the events the SDK streams, since its messages don't give a call's full tokens. A hook logs the tool calls about to run. `src/lib/research-openai.ts` is the agent on the OpenAI Agents SDK, as a Researcher that hands off to a Writer, both on Claude through the AI SDK. A guardrail in code refuses a question outside the agent's remit before any model call, and the SDK's tracing to OpenAI is off.

When comparing the three, count what isn't shared. LangGraph has its plan, its separate writing step and the 3 short messages that introduce them. The OpenAI agents have a few instructions each and a handoff that takes a model call. The Claude Agent SDK adds a short note about the machine and the date, and caches the prompt by itself, which makes its runs cheaper. None of them runs in the deployed app, which keeps its own loop; the Claude Agent SDK stays on the reply pipeline. [The comparison](frameworks.md) has the 15 runs, and [Tradeoffs](#tradeoffs) the 2 reasons.

Everything else is **fixed model calls** that choose no tools. Intake, document classification, extraction and memory take one call each, with a schema. A voice turn takes up to two, a recording one per 8 frames plus one to merge them, and a conversation summary is one call for plain text. A generated dashboard is one call.

**One table picks the model.** Each call names one of 8 tasks, and `content/defaults.json` gives the task its models in order, unless [the customer's file](#customers) has its own. Haiku comes first for most; Sonnet for generated pages and the evals' judge. After a rate limit, a server error or a failed connection, the call goes to Claude's other size, then to Google's Gemini. The research chain, the reply pipeline, the framework comparison and the terminal chat's replies aren't routed. [Routing](routing.md) has the table with the reason for each row, how the providers differ, what the person sees when models fail, and how each model scored in `pnpm routes`: on chat, extraction and triage Haiku came within 0.04 of Sonnet, for a 16th to a 19th of the cost, and the large Gemini was too overloaded to measure.

**Prices** per million tokens, from `src/lib/models.ts`:

| Model                   | Input | Output | Notes                                                  |
| ----------------------- | ----- | ------ | ------------------------------------------------------ |
| `claude-haiku-5-5`      | $0.10 | $0.50  | $0.50 and $2.50 when the prompt is over 100,000 tokens |
| `claude-sonnet-5-5`     | $2    | $10    | 20 times Haiku's base price                            |
| `gemini-3.5-flash-lite` | $0.30 | $2.50  | Free tier: the paid price, not billed                  |
| `gemini-3.8-flash`      | $1.50 | $7.50  | Free tier, as above; half this until January 1, 2027   |
| `qwen3.5:9b`            | $0    | $0     | Terminal only                                          |

Tokens read from the prompt cache cost a tenth of the input price on Haiku and Gemini, and a twentieth on Sonnet. Reading an email into a record costs about $0.0005, and a browser step about $0.0003.

## Data

1. **Requests** and what belongs to them (`reports`, `recordings`, `documents`) are in Postgres, and deleted together.
2. **The inbox** (`inbox`) keeps each uploaded file's bytes and status, so a retried step can read the file again. `notifications` is the outbox: messages are written there and shown on `/admin/inbox`, and nothing sends them yet.
3. **People's state**: `memories` holds facts by signed-in email, and `memory_resets` when someone asked to forget. Conversations stay in the browser's `localStorage`, so the server keeps no transcripts.
4. **Knowledge** is Markdown in `content/knowledge`, reviewed like code. `chunks` is its search index, which can be rebuilt. `notes` holds what the terminal's chat was asked to note.
5. **Tickets and contacts**: `ticket_drafts` holds, for a day, what the admin assistant prepared for GitHub. `shared_tickets` holds the customer's GitHub issues and WorkBot's requests in one shape, [described in The data layer](data-layer.md#one-shape). A trigger keeps a request's ticket in step, `syncs` says when GitHub's were last pulled and reconciled, and `ticket_log` how late each change arrived. Pages read the copy, never GitHub, so they work while GitHub is down. A ticket deleted there leaves the copy too. `contacts` holds the people and companies on GitHub's tickets and in documents, and outlives both. [Rules](data-layer.md#the-rules), not a model, clean both as they're saved, and `changes` keeps what they changed. `tickets`, the table from before, stays empty. `filings` holds one row for each ticket or comment WorkBot wrote on GitHub, by its key, so none is written twice. `page_copies` holds the web pages each person had WorkBot read, for a day, and `page_reads` how each read went, [described in The data layer](data-layer.md#the-web-pages-we-keep).
6. **Roles**: `roles` holds who has each [role](#roles), who gave it and when.
7. **Operations**: `prompts` holds the chat's prompt versions, `traces` each model call's cost and outcome (errors, with labels such as `[email]` for personal data, but never the prompt or reply), and `rate_limits` the counts all servers share.

Every row belongs to one customer, and Postgres shows each connection only its own: [The data layer](data-layer.md#each-customers-rows) says how.

### A chat message

1. The browser sends the conversation to `/api/chat`, which checks sign-in and the message's shape.
2. Three reads start together: the person's 50 newest memories from the `memories` table, the rate limit and their prompt version. If the memories fail or are slow, the reply goes on without them.
3. If the conversation is over about 24,000 tokens, Haiku sums up its middle.
4. The model gets the prompt, the memories and summary as a note, then the messages. It calls tools as needed, and the reply streams back.
5. After the reply, Haiku picks at most 3 new facts about the person and saves them to `memories`, ready for the next message.

So a message's memory has two sources: facts from Postgres, and the conversation the browser sends each time.

### A document

1. An admin uploads a file at `/admin/inbox`. It is stored in `inbox`, and an event starts the `document-approval` workflow.
2. Haiku tells its kind: invoice, email, letter or job posting. Any other document is rejected, and the uploader is told.
3. Haiku reads it into that kind's schema, with a confidence from 0 to 1 for each field.
4. **If any field is under 0.7, the extraction is doubtful.** An invoice over 5,000 needs a check too, by [a rule](data-layer.md#the-rules). The workflow messages [the finance leads](#roles) about an invoice over 5,000, doubtful or not, and every admin about any other document, or while nobody is a finance lead. It waits up to 3 days. Approving files it; rejecting it, or no answer, files nothing and tells the uploader.
5. Code, not a model, maps the record to a team and priority. One SQL statement saves the request and its document together, and the uploader gets a link.

A document sent through the new-request page or `POST /api/documents` skips the workflow. It's filed at once, and the request's page puts a **Check** badge on each doubtful field, and on a total over 5,000. The file itself isn't kept.

### Access levels

Only the people on a list in our database can sign in, and each has a level:

| Level      | Can do                                                                                                                                                                         |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **viewer** | Read requests, policies, the knowledge base and the entities open to employees, and manage their own settings. Nothing a viewer does calls a model.                            |
| **agent**  | Also file, edit and delete requests, from a form, a document or a call, add records, attach recordings and ask about them, run investigations, and use the chat and dashboards |
| **admin**  | Also open the admin area                                                                                                                                                       |

- **To change it:** an admin adds, changes and removes people at `/admin/users`. `pnpm users` does the same from a terminal, and adds the first admin to an empty database.
- **When it applies:** on the person's next request, even if they're signed in, since each request reads the list.
- **What someone sees below the level a page needs:** the not-found page, and no link to it. An API route answers 403, and 401 to someone signed out.
- **The last admin:** can't be removed or given a lower level, even when 2 admins do it to each other at once.
- **Someone removed:** keeps what they made, what WorkBot remembers about them and their roles, which count again if they're added back. The [services' keys](#services) they issued end for good, and [the GitHub token they connected](integrations.md#who-a-ticket-is-filed-as) is deleted.
- **Each customer:** has a list of its own, as with [every table](data-layer.md#each-customers-rows).

`src/lib/people.ts` keeps the list and `requireUser` and `apiUser` check it. `src/lib/access.test.tsx` tries every page, action and route at each level, and fails when a new one isn't in it. [D33](../brain/architecture/decisions.md#d33-the-people-who-may-sign-in-are-a-list-in-our-database) says why.

### Tools

Each tool a model can call names the lowest level that may use it, and checks the level of whoever the call is for before it does anything:

| Level      | Tools it adds                                                                                                    |
| ---------- | ---------------------------------------------------------------------------------------------------------------- |
| **public** | `find`, `ls`, `cat` and `grep` over the customer's `publicSections`, `calculator`, `read_url`                    |
| **viewer** | The same 4 over all 5 sections, `find_request`, `web_search`                                                     |
| **agent**  | `save_note`                                                                                                      |
| **admin**  | `find_ticket`, `find_contact`, `file_ticket`, `comment_on_ticket`, and `browse_site` in a terminal investigation |

- **Two checks:** `toolsFor` offers a model only the tools the level reaches, and `tool()` checks again on each call. So a wrong list, or a request whose title gives the model orders, still can't use a tool the person may not.
- **No level named:** the call counts as public. Forgetting to pass a level loses tools, and never adds one.
- **Where the level comes from:** the signed-in person, or the service whose key was sent, whoever it says it calls for. The terminal's programs pass admin, since whoever runs them has the database's password.
- **The web chat:** gets `readingTools`, which hold nothing that saves, files or comments, at any level.
- **Links in a reply:** only WorkBot's pages, the person's own links, search results and tickets open. Any other shows as text, so a request's title can't have the model write a link that carries a document's words out.
- **A lowered level:** the conversation goes on without the tools they lost. What those had already answered stays in it.

[D35](../brain/architecture/decisions.md#d35-each-tool-checks-the-callers-level) says why, and what stays open.

### Services

A service is another program that calls the API. It has a name, a level from the table above, and keys. An admin adds one at `/admin/users`, or with `pnpm users`, and copies its key, which is shown once:

```
curl https://<your WorkBot>/api/requests -H "Authorization: Bearer wb_…"
```

- **What a key opens:** the API routes its service's level allows, the admin ones included for an admin. It never opens a page, and an admin service isn't an admin: it gets no messages, holds no role, and doesn't count as the last one.
- **How long it lasts:** 7 days, unless the admin picks 30 days, another number up to 365, or never.
- **When its issuer leaves:** the keys an admin issued end when they're removed or get a lower level, since they saw them. Give each service a key from another admin first. Keys issued with `pnpm users` stay, since they name nobody: revoke those by hand.
- **To change a key without a stop:** issue a second one, move the program to it, then revoke the first. Revoking counts from the next request.
- **For whom:** a service can send `X-WorkBot-User: ana@example.com`. Traces then show `service:Intake service - ana@example.com`. It's the service's word, so it changes neither the level nor the rate limits, which are counted per service.
- **What it's answered:** 401 when the key is wrong, revoked or expired, 403 when the level is too low, 400 when the header isn't an email, and 503 when the database can't say. A request with a key is judged by it alone, even from a signed-in browser.
- **The chat:** offers the tools of the service's level, whoever it calls for, and keeps no memory and no copies of web pages for a service, which may speak for many people.
- **Each customer:** has its own services, so one customer's key means nothing to another.

`src/lib/services.ts` keeps them, with only the hash of each key. [D34](../brain/architecture/decisions.md#d34-services-have-a-level-and-keys-of-their-own) says why.

### Roles

A role says who is responsible for something, such as the finance lead for large invoices. An admin gives or removes it at `/admin/settings`, themselves included, and the page shows who gave each and when.

- **What it does:** only its holders are told about a document whose rule names the role, and only they can decide on it. Other admins see who it waits for. While nobody holds the role, every admin does both.
- **Who can hold it:** an admin, since reviews happen in the admin inbox. Someone who stops being one loses its powers at once. Their row stays, so they get the role back if they're made an admin again.
- **When it counts:** it's read at each message, page and decision. A new holder can decide on what already waits, and hears of it in the next daily reminder.
- **What it isn't:** a barrier between admins. Any admin can take the role, and the page then says so.
- **To add one:** add its `id` and `name` to `roles` in the customer's file, and name the `id` after `by` in a review rule in its rules, beside it. Both files are checked as the app builds. A role that no rule names does nothing.

`src/lib/roles.ts` reads them, and [D24](../brain/architecture/decisions.md#d24-roles-are-in-our-own-table) says why they're in our own table.

### Customers

A deployment serves one customer, from its own files. `CUSTOMER` names it as the app is built: `fieldstone-supply` when unset, or `harbor-dental`, a made-up dental practice whose assistant is DeskBot.

A setting comes from the product's defaults, then the customer's file, then the deployment: [the levels](config.md#the-levels). To add a customer, follow [the guide](config.md#add-a-customer).

The build carries the customer. The browser gets the assistant's name and the teams it shows, not the file. Every customer still answers from the same 52 sample documents, so DeskBot can name a team that Harbor Dental doesn't have. [D26](../brain/architecture/decisions.md#d26-a-customer-is-a-file-and-a-build) says why a customer is a build.

## Technology

| Need              | Choice                          | Reason                                                                 |
| ----------------- | ------------------------------- | ---------------------------------------------------------------------- |
| Web app and API   | Next.js on Vercel               | One codebase and one deploy, with a preview for each pull request      |
| Model calls       | AI SDK                          | Streaming, tools and typed output behind one interface                 |
| State and search  | Postgres with pgvector, on Neon | One database for rows, vectors and counters                            |
| Long jobs         | Inngest                         | Saves each step, retries it, and waits days without a running server   |
| Sign-in           | Neon Auth                       | Accounts sit with the database; an allowlist decides who gets in       |
| Search by meaning | Voyage `voyage-3.5`             | Finds a policy whose words differ from the question                    |
| Speech to text    | Cohere Transcribe               | Works in every browser that can record                                 |
| Checks            | Turborepo                       | Runs them in parallel, and skips what didn't change ([how](checks.md)) |
| Validation        | Zod                             | One schema checks requests, model output and rows                      |

## Tradeoffs

- **Haiku for most tasks**, and Sonnet only for generated pages and the evals' judge. Price: weaker answers on hard questions; Sonnet costs 20 times as much per token. On the 3 tasks [we measured](routing.md#the-measurements), Haiku scored within 0.04 of it.
- **Our own agent loop**, over a framework. Price: we maintain it; it stops on dollars and time. We ran LangGraph.js, the Claude Agent SDK and the OpenAI Agents SDK side by side and kept it, for 2 reasons: no framework did the job clearly better, and the one clear gap, cost, comes mostly from prompt caching, which our loop already does. [The comparison](frameworks.md) has the numbers.
- **Postgres for vectors and rate limits**, over a vector store and Redis. Price: one outage stops everything, and each limited call costs a query.
- **Conversations in the browser**, over a server table. Price: they don't follow a person to another device, and support can't read them.
- **A person reviews doubtful inbox documents**, over filing everything. Price: up to 3 days' delay.
- **Prompt versions in the database**, over code only. Price: the live prompt isn't in git, and the chat can't answer without the database.
- **Traces without text**, over full logs. Price: a bad answer can't be replayed.

## Reliability

**What exists**

- **Limits.** Per person: 20 chat and voice turns every 5 minutes; every 10 minutes, 10 new requests, 30 records of [entities](entities.md), 20 generated dashboards, 30 voice clips, 5 investigations and 5 recordings. Agents also stop on steps, and some on dollars and time. Reading a recording stops at 240 seconds.
- **Retries.** The app's model calls retry twice, and intake and voice once, each time through [every model of the task](routing.md#a-model-that-fails). Extraction gets 3 tries to fit its schema. Each workflow step retries 3 times; then a document not yet stored, rejected or expired is marked `failed`.
- **Guards.** Every page and route that reads or changes requests checks sign-in. `read_url` opens only public addresses, and in the chat only links from the conversation. Keys on messages and one run per item stop duplicates.
- **Alerts.** An hourly check messages operations if over 10% of the hour's calls failed, out of at least 10, or if 24 hours' spend passed $5 (`ALERT_DAILY_DOLLARS`): at most one failure alert an hour and one spend alert a day.

**When a service is down**

| Service       | What happens                                                                                                                                                                                     |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Voyage        | Search falls back to matching words                                                                                                                                                              |
| Cohere        | The voice line says it couldn't make that out; typing still works                                                                                                                                |
| Anthropic     | Each task moves to Gemini, within its free tier's limits, though its large model, for generated pages and research, is often overloaded; with Gemini down too, only the request form still works |
| **Postgres**  | **No fallback.** Requests can't be read or saved, and the chat answers 503                                                                                                                       |
| **Neon Auth** | **No fallback.** Everyone counts as signed out                                                                                                                                                   |
| **Inngest**   | **No fallback.** Inbox uploads are refused and can be sent again; direct uploads still work                                                                                                      |

**What's missing**, each a proposed backlog item:

- **Circuit breaker:** stop calling a failing service for a while. Today every call tries the failing model first.
- **Response cache:** answer a repeated question without paying again. Only the prompt and tool definitions are cached today.
- **Server-side transcripts:** keep conversations across devices, and let a bad answer be looked into.

## Audit

What each principle of Day 26 costs WorkBot, counted on 2026-12-24 at commit `5ab049c`. Files are source files, without tests; tests are named apart.

| Principle                                                    | What WorkBot does                                                                                                                                                                                               | Files                                                                                           | Deploys                                                         | Failure modes                                                                                                                                           |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **One deployable, with modules**                             | One Next.js app, and a second one, `site/`, that isn't deployed. Workflow steps run in the app, called by Inngest                                                                                               | The site's page is 47 lines, with [11 files around it](#the-counts)                             | 1. The site would be a second                                   | Inngest down: inbox uploads are refused. The site: none, since nobody can open it                                                                       |
| **Postgres with JSONB, no document database**                | One Postgres, 15 tables. 9 JSONB columns hold what a model shapes: records, findings, scenes                                                                                                                    | Nothing extra                                                                                   | Nothing extra                                                   | Postgres down stops requests and chat: there is no fallback                                                                                             |
| **Tools to find and read, no retrieval pipeline by default** | Models use `find`, `ls`, `cat` and `grep`. Embeddings serve only `find`                                                                                                                                         | 1, `embeddings.ts` (189 lines)                                                                  | 1 step by hand: `pnpm knowledge:index` after a document changes | A forgotten step leaves `find` on old text. Voyage down: search matches words                                                                           |
| **Thin routes, plain functions, typed queries**              | Routes and actions call functions in `src/lib`, which hold their own SQL. No controller, service or repository classes                                                                                          | Nothing: no layer to pass through. A typed column has [its own price](#the-counts)              | Nothing                                                         | Nothing                                                                                                                                                 |
| **One agent, and a second only when an eval shows it helps** | 1 design delegates, with no eval of it: the terminal's reply pipeline (3 subagents). The research analyst's 2 specialists went in WB-171, when the eval showed no gain                                          | 2: `reply.ts` and `reply-hooks.ts` (820 lines)                                                  | Nothing                                                         | Nothing in production: the pipeline runs only in the terminal. [Dollars and seconds](#what-delegation-costs) are below                                  |
| **Configuration for what varies by customer**                | Models, prompt versions, documents and, since WB-170, the customer: a file in `content/customers` holds its names, teams, roles, filing rules, models and public sections, and one beside it its cleaning rules | [2 for a new customer](#the-counts), and 4 more when its documents need other folders or owners | 1 more for each customer: one deployment serves one customer    | A wrong file fails the build. Removing a team that still has requests breaks the pages that read them, and renaming one stops the database from opening |
| **Boring technology**                                        | Postgres, a hosted queue and serverless functions. Inbox files are bytes in Postgres, not in object storage; other uploads aren't kept                                                                          | 6 for the finished framework comparison (1,589 lines, 6 packages)                               | Nothing: it never runs in the app                               | Nothing in production                                                                                                                                   |

### The counts

**A new customer: 2 new files and no code**, `content/customers/<id>.json` and `<id>.rules`, since WB-191. `src/lib/customer.ts` and `src/lib/rules.ts` check them. It was 16 files of code until WB-170.

- **4 more when its documents need other folders or owners:** `src/lib/knowledge-layout.ts`, `src/lib/policies.ts`, `src/lib/policy-slugs.ts` and `src/app/knowledge/page.tsx` describe the knowledge base's sections and owners.
- **By hand on a database that already has a chat prompt:** a new version at `/admin/prompts`, since the chat reads its prompt from there.
- **Not renamed:** the public site, the terminal, logs, traces, the eval judge and the signatures on GitHub tickets say WorkBot, the product's name.
- **Not counted:** the customer's documents and eval cases, which are content, and the tests that name Fieldstone Supply's teams.

**A new request field: 20 files**, for one used everywhere `priority` is.

- **To store, file and show it, 12:** `schema.ts`, `documents.ts`, `intake.ts` and `catalog.ts` in `src/lib`; `model.ts`, `store.ts`, `summary.ts`, `actions.ts` and `file-from-page.ts` in `src/lib/requests`; `request-form.tsx` and `request-detail.tsx` in `src/components`; and the edit page. A plain text field, such as `details`, stops here.
- **To choose, sort and track it, 5 more:** `options.ts` and `sort.ts` in `src/lib/requests`, `src/lib/analytics.tsx`, `request-tags.tsx` and `requests-table.tsx`.
- **To score it in the evals, 3 more:** `src/lib/eval.ts`, `src/lib/eval-suite.ts` and `cli/candidates.ts`.

The API's types need no change, since they reuse the model's schema. When the model gains a required field, the compiler names none of the other 19, only 6 test files.

**The public site: 12 files**, for a 47-line page.

- **Configuration, 7:** `package.json`, `tsconfig.json`, `next.config.ts`, `eslint.config.mjs`, `.gitignore`, `AGENTS.md`, `CLAUDE.md`
- **The rest, 4:** `layout.tsx`, `globals.css`, `favicon.ico` and a test

### What delegation costs

**The research analyst's specialists didn't earn their cost.** On 2026-12-24, at commit `a03504f`, 3 designs answered the 17 `answer` cases of the golden set, once each, and the evals' judge (Sonnet) scored each report against its case's criteria:

| Design                                        | Score |   SD | Dollars per question | Seconds per question |
| --------------------------------------------- | ----: | ---: | -------------------: | -------------------: |
| Analyst on Sonnet, with a specialist on Haiku |  0.98 | 0.06 |              $0.0114 |                 16.6 |
| One agent, on Sonnet                          |  0.99 | 0.03 |              $0.0169 |                  8.9 |
| **One agent, on Haiku**                       |  1.00 | 0.01 |              $0.0010 |                  6.6 |

- **The rule, written before the run:** a run without a report scores 0. Every design within noise of the best score is a candidate, and the cheapest candidate wins. If it costs more than a design it beat, a person decides.
- **The result:** a difference of up to 0.06, one answer in 17, is noise, so the 3 scores are a tie and the cheapest wins. It was also the fastest. The run cost $0.67, the judge included.
- **What it didn't test:** the web, since no case needs it, so the web specialist never ran. The live test, `src/lib/investigate.live.test.ts`, has one run read both a policy and a public page. The cases are short questions on 2 of the 5 sections, not a request's title and details, and nearly every score is 1, so harder work could still tell the designs apart. Searches matched words only, and 4 cases ran at a time, which may add to the seconds.
- **What one agent gives up:** the specialist that read the web couldn't open the documents, only see the findings so far. One agent holds both, so a malicious page, or a request's own text, could try to talk it into leaking a document's words. WB-173 closed 2 narrow ways out that production had. The links a request names, 10 at most, are all read as the run starts, before the model answers, so which ones it opens and in what order tells their server nothing. And a report on the request's page links only to WorkBot's own pages and to pages its findings cite, by their exact address, so a link made up to carry a document's words can't be clicked. One sliver stays: which of the cited pages a report links to could hint at a word or a number, if a reader clicks the link. Closing it would take a report with no outside links. `read_url` opens no address that a page makes up. 2 wider ways are closed only because production lacks what they need: a web search, whose words and opened results could carry some out, needs `BRAVE_SEARCH_API_KEY`, and a browser, which only the terminal has, can fill in a form or go on to any public address. Look at this again before setting that key.

**Before and after.** What the change did, from the analyst with its specialists to one agent on Haiku:

|                                        |  Before |   After |
| -------------------------------------- | ------: | ------: |
| Agents                                 |       3 |       1 |
| Prompts                                |       3 |       1 |
| Lines in `src/lib/investigate.ts`      |     868 |     583 |
| Lines in `src/lib/investigate.test.ts` |   1,456 |     530 |
| Score                                  |    0.98 |    1.00 |
| Dollars per question                   | $0.0114 | $0.0010 |
| Seconds per question                   |    16.6 |     6.6 |

The lines were counted at `832e7c3`, before, and `516e6f0`, after. The scores, dollars and seconds come from the run at `a03504f`, and the 2 scores are within noise. The 3 agents were the analyst and its 2 specialists, of which the run used one. Both designs add a sentence to a prompt when web search is on, which isn't counted. The decision is [D18](../brain/architecture/decisions.md#d18-one-agent-investigates-a-request).

The score, dollars and seconds of each case:

| Case                 | Analyst + specialists | One agent, large    | One agent, small   |
| -------------------- | --------------------- | ------------------- | ------------------ |
| refund-over-limit    | 1.00, $0.0126, 13 s   | 1.00, $0.0238, 9 s  | 1.00, $0.0010, 7 s |
| expense-deadline     | 1.00, $0.0126, 16 s   | 1.00, $0.0231, 12 s | 1.00, $0.0010, 8 s |
| hotel-limit          | 1.00, $0.0129, 17 s   | 1.00, $0.0108, 7 s  | 1.00, $0.0006, 5 s |
| record-retention     | 1.00, $0.0118, 13 s   | 1.00, $0.0177, 8 s  | 1.00, $0.0009, 5 s |
| not-covered          | 0.90, $0.0097, 15 s   | 0.95, $0.0157, 9 s  | 1.00, $0.0008, 6 s |
| add-spouse           | 1.00, $0.0094, 18 s   | 0.90, $0.0171, 8 s  | 1.00, $0.0010, 7 s |
| deletion-request     | 1.00, $0.0121, 17 s   | 1.00, $0.0125, 7 s  | 0.95, $0.0008, 6 s |
| client-dinner-wine   | 1.00, $0.0113, 18 s   | 1.00, $0.0160, 10 s | 1.00, $0.0009, 7 s |
| chair-over-limit     | 1.00, $0.0147, 23 s   | 1.00, $0.0180, 9 s  | 1.00, $0.0012, 8 s |
| sev2-updates         | 1.00, $0.0094, 15 s   | 1.00, $0.0140, 8 s  | 1.00, $0.0011, 7 s |
| laptop-backup        | 1.00, $0.0103, 15 s   | 1.00, $0.0159, 13 s | 1.00, $0.0008, 4 s |
| damaged-item         | 1.00, $0.0097, 16 s   | 1.00, $0.0196, 10 s | 1.00, $0.0011, 7 s |
| abroad-three-weeks   | 1.00, $0.0097, 16 s   | 1.00, $0.0158, 8 s  | 1.00, $0.0013, 8 s |
| lost-laptop          | 0.75, $0.0157, 21 s   | 1.00, $0.0245, 11 s | 1.00, $0.0012, 8 s |
| starter-cant-pay     | 1.00, $0.0109, 16 s   | 1.00, $0.0104, 6 s  | 1.00, $0.0009, 7 s |
| leave-carry-over     | 1.00, $0.0080, 13 s   | 1.00, $0.0126, 7 s  | 1.00, $0.0006, 4 s |
| small-contract-legal | 1.00, $0.0136, 20 s   | 1.00, $0.0194, 10 s | 1.00, $0.0011, 8 s |

**The reply pipeline is the next to measure.** On 5 questions of `pnpm compare:retrieval`, before this change, its orchestrator, researcher, writer and editor cost $0.0407 and took 22.6 seconds a question, 3.5 times the analyst's dollars. It runs only in the terminal.

### The 4 questions

- **How many places does a new field touch?** On a request, 20 files, or 12 for plain text. On an [entity](entities.md), one description. [The guide](config.md#the-numbers) counts the files behind it.
- **What happens when a provider is down?** [Reliability](#reliability) has the table. Models, search and transcription have a fallback; Postgres, Neon Auth and Inngest don't.
- **Can one engineer run it all locally?** Almost. `pnpm dev` uses an embedded Postgres when `DATABASE_URL` isn't set, and `pnpm inngest` runs the workflows. Sign-in still needs Neon Auth, and replies need a model key.
- **Can an agent regenerate a part from configuration?** The model routes, the chat's prompt, the knowledge base, the customer's teams and filing rules, and the [entities](entities.md), yes.

### The 2 migrations

1. **Move the customer into configuration.** Done in WB-170. It was the largest cost in deploys: each new customer was a copy of the code that differed in 16 files, and every later change had to be merged into it. The decision is [D19](../brain/architecture/decisions.md#d19-what-varies-by-customer-lives-in-one-configuration-file).
2. **Test the research analyst against one agent.** Done in WB-171. It was the largest cost in dollars and seconds above that the deployed app pays. [One agent on Haiku](#what-delegation-costs) did as well for an 11th of the cost, so it replaced the analyst and its specialists: [D18](../brain/architecture/decisions.md#d18-one-agent-investigates-a-request).

**Why the others stay**

- **A request field** touches more files, 20, but once for every customer, with one deploy. It is the price of a typed column.
- **The reply pipeline** costs about 4 cents a question, but only when an engineer types `/reply`: nothing in production. It is the next delegation to measure.
- **The site** stays a second app: a public page with no database is a different thing. Folding it in would save 7 configuration files.
- **The framework comparison** costs nothing in production, and about 5 cents each time an engineer runs it. Its 6 packages stay until someone removes it.
- **Inbox files in Postgres** cost at volume, not today.

## The code in detail

How the pieces connect. Solid arrows run on Vercel; the dotted Qwen path and everything under "Local machine only" never run in the deployed app, and `site/` isn't deployed. A voice call and `POST /api/intake` file a request through `intake.ts`, where a model picks its team, priority and title; the form and `POST /api/requests` save what the person chose, a document is filed by `documents.ts`, and the chat files none.

```mermaid
flowchart TB
  subgraph Clients["Clients"]
    Browser["Browser (signed-in employee)"]
    Visitor["Public visitor"]
    Terminal["Terminal: pnpm chat / scrape / browse / video / extract / eval / eval:generate / routes / rule / generate / knowledge:index / users"]
    ClaudeCode["Claude Code (.mcp.json)"]
  end

  subgraph Unshipped["Built, not deployed"]
    Site["site/ (workbot-site)<br/>public landing page"]
  end

  subgraph Vercel["Vercel"]
    subgraph App["WorkBot app (Next.js App Router)"]
      Proxy["proxy: session-cookie redirect"]
      Auth["lib/auth.ts<br/>Neon Auth · people.ts: the list · levels.ts<br/>requireUser · api-user.ts: apiUser · services.ts: keys"]
      RateLimit["lib/rate-limit.ts"]

      subgraph Pages["Pages (Server Components)"]
        PReq["/requests · /requests/new · /requests/[id] · edit"]
        PChat["/chat"]
        PVoice["/voice"]
        PKnow["/knowledge · /policies (public)"]
        PAdmin["/admin · overview · inbox · traces · prompts · evals · tickets · assistant · users · settings<br/>generated: vendors · locations"]
        PDash["/dashboards · /settings"]
      end

      subgraph Actions["Server Actions (lib/requests/actions.ts)"]
        AInv["investigateRequest"]
        ARec["attachRecording / askAboutRecording"]
        ADoc["submitDocument"]
        ACrud["create / edit / status / delete"]
      end

      subgraph API["API routes (/api/*)"]
        RChat["/chat"]
        RIntake["/intake"]
        RReq["/requests"]
        RDocs["/documents"]
        RVoice["/voice"]
        RTrans["/transcribe"]
        RGen["/generate"]
        RHealth["/health"]
        RInngest["/inngest"]
        RHook["/github-webhook"]
        REntities["/admin/vendors · /admin/locations<br/>(generated)"]
      end

      subgraph Core["Domain libs (src/lib)"]
        Chat["chat.ts · reply.ts · context.ts<br/>memory.ts · conversations.ts<br/>source-links.ts: paths → links"]
        Tools["tools.ts: readingTools<br/>links.ts: the links a reply may read and show<br/>tool.ts: toolsFor, the level check<br/>knowledge-tools.ts: find · ls · cat · grep"]
        Intake["intake.ts → team, priority, title"]
        Investigate["investigate.ts<br/>one agent"]
        Research["research.ts · web.ts · scrape.ts<br/>page-cache.ts: readKeptPage · pageReads"]
        ResearchAgent["research-agent.ts<br/>one agent for 3 frameworks"]
        Docs["documents.ts: ingest<br/>extract.ts · document-model.ts<br/>classify → fittingKind → toRequest"]
        Video["video.ts: ffmpeg frames → notes → timeline"]
        Voice["voice-model.ts (reducer) · voice.ts<br/>recorder.ts (client)"]
        Transcribe["transcribe.ts: ffmpeg → 16 kHz FLAC"]
        Knowledge["knowledge.ts · embeddings.ts<br/>content/knowledge"]
        Customer["customer.ts: customer · settings<br/>settings.ts: resolve · check-file.ts<br/>content/customers · defaults.json"]
        Providers["routing.ts: task → model<br/>providers.ts · models.ts · catalog.ts"]
        Analytics["analytics (PostHog events)"]
        Prompts["prompts.ts: promptOf<br/>versions · split"]
        Tracing["tracing.ts: withTrace · traced<br/>redact.ts: labels in errors<br/>traceSummary · modelHealth · spend"]
        Scoreboard["scoreboard.ts<br/>eval runs · frameworks · fleet"]
        GitHubMcp["github.ts: withGitHub<br/>mcp.ts: connect · withConnection"]
        Tickets["tickets.ts: syncTickets · reconcile · receiveIssue<br/>ticketOf · saveTickets · listTickets · findTickets"]
        Contacts["contacts.ts: findContacts · listContacts<br/>document-contacts.ts: contactOf"]
        Rules["rules.ts: cleanContact · teamOf · reviewReasons · reviewerRole<br/>rule-language.ts: readRules · printRules<br/>content/rules.rules · customers/*.rules"]
        Entities["entities.ts · entity-links.ts (generated)<br/>entity.ts · entity-store.ts · entity-route.ts · entity-actions.ts<br/>content/entities"]
        Roles["roles.ts: heldRoles · reviewersOf<br/>role-actions.ts: changeRole"]
        TicketTools["ticket-tools.ts: find_request · find_ticket · find_contact<br/>file_ticket · comment_on_ticket · filings.ts: writeOnce<br/>ticket-drafts.ts: draftTools · sendDraft"]
      end

      subgraph Inngest["src/inngest"]
        IClient["client.ts (workbot)"]
        IEvents["events.ts: document/received<br/>document/reviewed · reminders/requested<br/>tickets/sync.requested"]
        IFuncs["functions.ts: document-approval · reminders · sync-tickets · reconcile-tickets · delete-old-data · watch<br/>inbox.ts · notify.ts · retention.ts"]
      end
    end
  end

  subgraph Local["Local machine only"]
    LangGraph["research-langgraph.ts<br/>the agent on LangGraph.js (pnpm frameworks)"]
    AgentSdks["research-claude.ts · research-openai.ts<br/>the agent on the Claude and OpenAI Agents SDKs"]
    BrowserAgent["browser-agent.ts + browse.ts<br/>Chrome via playwright-core"]
    Bounds["bounds.ts + boundsProxy"]
    Ollama["Ollama · Qwen"]
    IDev["pnpm inngest (dev server :8288)"]
    McpDb["mcp/database.ts → src/mcp/database.ts<br/>read-only role"]
    McpPh["mcp/posthog.ts → src/mcp/posthog.ts"]
  end

  subgraph External["External services"]
    Neon[("Neon Postgres + pgvector<br/>requests · notes · memories · memory_resets<br/>chunks · reports · recordings · documents · rate_limits<br/>inbox · notifications · traces · prompts · shared_tickets · contacts · syncs · ticket_log · page_copies · page_reads · filings · ticket_drafts · roles · people · github_tokens · services · service_keys<br/>generated: vendors · locations")]
    Anthropic["Anthropic API"]
    Gemini["Gemini API"]
    Cohere["Cohere cohere-transcribe-2.0"]
    Voyage["Voyage voyage-3.5 embeddings"]
    PostHog["PostHog"]
    InngestCloud["Inngest Cloud"]
    Web["Public web"]
    GitHub["GitHub: nightly eval runs<br/>(eval_scoreboard branch)"]
    GitHubTickets["GitHub: the customer's tickets<br/>(its MCP server, and a webhook)"]
  end

  Visitor -. "not live yet" .-> Site
  Visitor --> PKnow
  Browser --> Proxy --> Pages
  Pages --> Auth
  Pages --> Actions
  Browser --> API
  API --> Auth
  API --> RateLimit
  Actions --> RateLimit

  RChat --> Chat --> Tools --> Knowledge
  ResearchAgent --> Knowledge
  LangGraph --> ResearchAgent
  AgentSdks --> ResearchAgent
  AgentSdks --> Tracing
  AgentSdks --> Anthropic
  LangGraph --> Tracing
  LangGraph --> Anthropic
  LangGraph -. saved runs .-> Neon
  Chat --> Providers
  RIntake --> Intake
  RReq --> Neon
  ACrud --> Neon
  RDocs --> Docs
  ADoc --> Docs
  RVoice --> Voice --> Intake
  RTrans --> Transcribe --> Cohere
  AInv --> Investigate --> Research --> Web
  Investigate --> Tools
  PAdmin --> Scoreboard --> GitHub
  GitHubMcp --> GitHubTickets
  ARec --> Video

  Intake --> Providers
  Docs --> Providers
  Video --> Providers
  Investigate --> Providers
  Voice --> Providers
  Providers --> Anthropic
  Providers -. "when Claude is down,<br/>or ROUTES says so" .-> Gemini
  Providers --> Tracing --> Neon
  PAdmin --> Tracing
  PAdmin --> Scoreboard
  PAdmin --> Prompts --> Neon
  RChat --> Prompts
  Providers -.terminal only.-> Ollama

  Knowledge --> Voyage
  Knowledge --> Neon
  Intake --> Neon
  Docs --> Neon
  Video --> Neon
  Investigate --> Neon
  Chat --> Neon
  RateLimit --> Neon

  Actions --> Analytics
  API --> Analytics
  Analytics --> PostHog

  RInngest --> IClient --> IEvents --> IFuncs
  IClient -- "cloud mode (Vercel)" --> InngestCloud
  IClient -- "dev mode" --> IDev
  PAdmin -- "inbox-actions.ts: send events" --> IClient
  PAdmin --> Roles
  PAdmin --> Entities --> Neon
  REntities --> Entities
  IFuncs --> Roles
  Roles --> Rules
  Roles --> Neon
  IFuncs --> Docs
  IFuncs --> Neon
  IFuncs -- "watch" --> Tracing
  IFuncs -- "watch" --> Research
  GitHubTickets -. "webhook" .-> RHook --> Tickets
  IFuncs -- "sync-tickets, reconcile-tickets" --> Tickets
  PAdmin -- "ticket-actions.ts: Sync now" --> Tickets
  Tickets --> GitHubMcp
  Tickets --> Rules
  Contacts --> Rules
  Contacts --> Neon
  Research -- "page-cache.ts" --> Neon
  Docs --> Rules
  Docs --> Contacts
  Terminal --> TicketTools --> Tickets
  TicketTools -- "after a yes" --> GitHubMcp
  Tickets --> Neon

  Terminal --> Chat
  Terminal --> Research
  Terminal --> Prompts
  Terminal --> Docs
  Terminal --> Video
  Terminal --> Knowledge
  Terminal --> BrowserAgent --> Bounds --> Web

  ClaudeCode --> McpDb --> Neon
  ClaudeCode --> McpPh --> PostHog
```
