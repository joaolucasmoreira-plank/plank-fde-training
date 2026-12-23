# WorkBot's architecture

WorkBot takes a company's work requests from people, documents and calls, and answers questions about its policies. This document is for the engineer who changes it next. [`AGENTS.md`](../AGENTS.md) holds the detailed map and the code's rules.

## System

```mermaid
flowchart LR
  subgraph Entry["Entry points"]
    Web["Web app<br/>chat, voice, requests, admin"]
    API["API<br/>/api/*"]
    CLI["Terminal<br/>pnpm chat and tools"]
  end

  App["WorkBot app<br/>Next.js on Vercel"]
  Engine["Workflow engine<br/>Inngest"]
  DB[("Postgres + pgvector<br/>Neon")]

  subgraph Models["Models"]
    Claude["Claude Haiku and Sonnet<br/>Anthropic API"]
    Gemini["Gemini Flash-Lite and Flash<br/>Gemini API"]
    Qwen["Qwen on Ollama<br/>local"]
  end

  subgraph Outside["Outside services"]
    Auth["Neon Auth<br/>sign-in"]
    Voyage["Voyage<br/>embeddings"]
    Cohere["Cohere<br/>transcription"]
    PostHog["PostHog<br/>analytics"]
    Pages["Public web pages"]
  end

  Web --> App
  API --> App
  App -- "sends events" --> Engine
  Engine -- "runs steps at /api/inngest" --> App
  App --> DB
  App --> Claude
  App -. "when Claude is down,<br/>or ROUTES says so" .-> Gemini
  App --> Auth
  App --> Voyage
  App --> Cohere
  App --> PostHog
  App --> Pages
  CLI --> DB
  CLI --> Claude
  CLI -.-> Gemini
  CLI -.-> Qwen
  CLI --> Voyage
  CLI --> Pages
```

The terminal runs the same modules as the app, on the engineer's machine. Qwen and the browser agent run only there.

## Agents

An agent here is a model that chooses its next step, or a chain of model calls that does one job.

| Agent                         | Pattern                                                            | Model                                       | Tools                                                                                                                                                                         | A run ends                                                         |
| ----------------------------- | ------------------------------------------------------------------ | ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Web chat                      | One agent with a tool loop                                         | `chat`: Haiku                               | `find`, `ls`, `cat` and `grep` over the FAQ and policies, a calculator, `read_url`                                                                                            | When it answers, or after 8 steps                                  |
| Research analyst              | Orchestrator, with 2 specialists as its tools                      | `research`: Sonnet                          | `ask_knowledge_base`, `ask_web`, `write_report`                                                                                                                               | At the report, 15 steps, $0.50 or 5 minutes (4 on the page)        |
| Knowledge and web specialists | Tool loop                                                          | Haiku                                       | Knowledge: the 4 above, over all 5 sections. Web: `read_url`, `web_search` if a Brave key is set (none is today), and in the terminal the browser agent. Both: `save_finding` | When it answers, or at 8 steps, $0.20 or 90 seconds                |
| Browser agent (terminal)      | Loop of one screenshot, one action                                 | Haiku                                       | Click, type, press, scroll, go to a page, wait                                                                                                                                | At `done`, `give_up`, 10 steps by default or 5 minutes             |
| Research chain (terminal)     | Fixed chain: plan, gather, notes, answer                           | Haiku plans; Sonnet takes notes and answers | None: code gathers the sources                                                                                                                                                | After its fourth step                                              |
| Reply pipeline (terminal)     | Claude Agent SDK orchestrator over a researcher, writer and editor | Haiku researches; Sonnet does the rest      | Knowledge search and the 3 subagents                                                                                                                                          | On approval, after 2 revisions, or at 30 turns, $0.50 or 5 minutes |

Each pattern has the fewest moving parts its task allows. A chat question needs an unknown number of lookups, so one loop is enough. An investigation reads many pages, so specialists read them and the analyst sees only the findings. A web page with no API can only be seen, one screenshot at a time. The research chain's steps never change, so code orders them. A customer reply needs a second reader, so an editor may send it back twice, and code, not the prompt, refuses a reply without citations or approval.

**One research agent for three frameworks** is defined in `src/lib/research-agent.ts`, and runs on each with `pnpm frameworks`. It is there to compare LangGraph.js, the Claude Agent SDK and the OpenAI Agents SDK, so everything but the framework is shared: Haiku, one prompt, 12 model calls at most, 4 tools, 5 questions with the documents that answer them, and one result. Its tools are `search`, which matches words only, `read_url`, which reads only `knowledge://section/slug` addresses, `save_finding`, which refuses a source the run didn't read, and `write_report`. They write to a notebook made for each run, which also logs every call that reaches a tool; a call the framework refuses itself, such as one to a tool that doesn't exist, is for that framework's code to add. Each model call is priced on its own, and a model with no listed price is refused.

`src/lib/research-langgraph.ts` is that agent as a LangGraph.js graph of 4 steps: `plan` lists what to look up, `research` and `tools` take turns until the model asks for no more tools or one call is left, and `write` spends that call on the report. The 12 calls cover all of it: 1 to plan, up to 10 to research and 1 to write. Each step returns only what it adds, and a reducer per field merges it into the state: new messages and usage are appended, time is summed. LangGraph saves the state after each step, before the next one starts, so a killed run loses only the step it was in. It saves to LangGraph's own tables, in the Postgres schema `langgraph`, which nothing clears, or to memory without Postgres. A run holds a Postgres lock on its thread, so two processes never continue the same one and pay twice. Claude is called through the AI SDK, not LangChain's client, so the calls show on `/admin/traces`. Every request carries the same 4 tools, since Claude's API refuses its own earlier thinking when the tools change; the tool choice says which ones a step may call, and a `write_report` before `write` is refused.

`src/lib/research-claude.ts` is the agent on the Claude Agent SDK: one agent, whose loop the SDK runs in a separate Claude Code process. The code around it serves the 4 tools, turns off everything the SDK would add from this machine that can be turned off, and counts each model call from the events the SDK streams, since its messages don't give a call's full tokens. A hook logs the tool calls about to run. `src/lib/research-openai.ts` is the agent on the OpenAI Agents SDK, as a Researcher that hands off to a Writer, both on Claude through the AI SDK. A guardrail in code refuses a question outside the agent's remit before any model call, and the SDK's tracing to OpenAI is off.

When comparing the three, count what isn't shared. LangGraph has its plan, its separate writing step and the 3 short messages that introduce them. The OpenAI agents have a few instructions each and a handoff that takes a model call. The Claude Agent SDK adds a short note about the machine and the date, and caches the prompt by itself, which makes its runs cheaper. None of them runs in the deployed app, which keeps its own loop; the Claude Agent SDK stays on the reply pipeline. [The comparison](frameworks.md) has the 15 runs, and [Tradeoffs](#tradeoffs) the 2 reasons.

Everything else is **fixed model calls** that choose no tools. Intake, document classification, extraction and memory take one call each, with a schema. A voice turn takes up to two, a recording one per 8 frames plus one to merge them, and a conversation summary is one call for plain text. A generated dashboard is one call.

**One table picks the model.** Each call names its task, and `src/lib/routing.ts` gives the task its routes, in order:

| Task        | Used for                                      | First route       | Then              | Last           |
| ----------- | --------------------------------------------- | ----------------- | ----------------- | -------------- |
| `chat`      | Web chat replies                              | `anthropic/small` | `anthropic/large` | `google/small` |
| `generate`  | Dashboards and other generated pages          | `anthropic/large` | `anthropic/small` | `google/large` |
| `research`  | The research analyst                          | `anthropic/large` | `anthropic/small` | `google/large` |
| `summarize` | Conversation summaries                        | `anthropic/small` | `anthropic/large` | `google/small` |
| `extract`   | Document records, facts to remember           | `anthropic/small` | `anthropic/large` | `google/small` |
| `triage`    | Intake, voice line, telling a document's kind | `anthropic/small` | `anthropic/large` | `google/small` |
| `read`      | Research specialists, web pages, recordings   | `anthropic/small` | `anthropic/large` | `google/small` |
| `judge`     | Scoring answers in `pnpm eval`                | `anthropic/small` | `anthropic/large` | `google/small` |

**A call its model can't answer goes to the next one.** `chain` in the same module moves on after a rate limit, a server error or a failed connection, never after a refusal, a bad request, a wrong key or a time limit, which covers the whole chain. An agent's dollar limit can be passed by one step when a dearer model takes over. A streamed reply moves on only before its first words. Each call starts at the first model again, so one chat reply can use two models. A fallback whose key is missing is left out. Google comes last because its free tier may use what it's sent: during an Anthropic outage, what the task works on goes there. To keep it from going, unset `GEMINI_API_KEY`.

When every model fails, the AI SDK tries the whole chain twice more, then the chat keeps the message and says "WorkBot cannot reach its model right now. Try again in a minute.", with a Retry button. To rehearse it, `OUTAGE` names providers or models that fail with no request made, such as `OUTAGE=claude-haiku-5-5` or `OUTAGE=anthropic,google`; `/admin/traces` shows each failed call and the one that answered. Costs count the model that answered.

The `ROUTES` setting puts another route first, such as `ROUTES=chat=google/small`, with the task's others behind it, and a pair it doesn't know stops the build. The research chain, the reply pipeline, the framework comparison and the terminal chat's replies aren't routed.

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
5. **Operations**: `prompts` holds the chat's prompt versions, `traces` each model call's cost and outcome (errors, but never the prompt or reply), and `rate_limits` the counts all servers share.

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
4. **If any field is under 0.7, the extraction is doubtful.** The workflow messages every admin and waits up to 3 days. Approving files it; rejecting it, or no answer, files nothing and tells the uploader.
5. Code, not a model, maps the record to a team and priority. One SQL statement saves the request and its document together, and the uploader gets a link.

A document sent through the new-request page or `POST /api/documents` skips the workflow. It's filed at once, and the request's page puts a **Check** badge on each doubtful field. The file itself isn't kept.

## Technology

| Need              | Choice                          | Reason                                                               |
| ----------------- | ------------------------------- | -------------------------------------------------------------------- |
| Web app and API   | Next.js on Vercel               | One codebase and one deploy, with a preview for each pull request    |
| Model calls       | AI SDK                          | Streaming, tools and typed output behind one interface               |
| State and search  | Postgres with pgvector, on Neon | One database for rows, vectors and counters                          |
| Long jobs         | Inngest                         | Saves each step, retries it, and waits days without a running server |
| Sign-in           | Neon Auth                       | Accounts sit with the database; an allowlist decides who gets in     |
| Search by meaning | Voyage `voyage-3.5`             | Finds a policy whose words differ from the question                  |
| Speech to text    | Cohere Transcribe               | Works in every browser that can record                               |
| Validation        | Zod                             | One schema checks requests, model output and rows                    |

## Tradeoffs

- **Haiku for most tasks**, and Sonnet only for generated pages and the research analyst. Price: weaker answers on hard questions; Sonnet costs 20 times as much.
- **Our own agent loop**, over a framework. Price: we maintain it; it stops on dollars and time. We ran LangGraph.js, the Claude Agent SDK and the OpenAI Agents SDK side by side and kept it, for 2 reasons: no framework did the job clearly better, and the one clear gap, cost, comes mostly from prompt caching, which our loop already does. [The comparison](frameworks.md) has the numbers.
- **Postgres for vectors and rate limits**, over a vector store and Redis. Price: one outage stops everything, and each limited call costs a query.
- **Conversations in the browser**, over a server table. Price: they don't follow a person to another device, and support can't read them.
- **A person reviews doubtful inbox documents**, over filing everything. Price: up to 3 days' delay.
- **Prompt versions in the database**, over code only. Price: the live prompt isn't in git, and the chat can't answer without the database.
- **Traces without text**, over full logs. Price: a bad answer can't be replayed.

## Reliability

**What exists**

- **Limits.** Per person: 20 chat and voice turns every 5 minutes; every 10 minutes, 10 new requests, 20 generated dashboards, 30 voice clips, 5 investigations and 5 recordings. Agents also stop on steps, and some on dollars and time. Reading a recording stops at 240 seconds.
- **Retries.** The app's model calls retry twice, and intake and voice once, each time through every model of the task. Extraction gets 3 tries to fit its schema. Each workflow step retries 3 times; then a document not yet stored, rejected or expired is marked `failed`.
- **Guards.** Every page and route that reads or changes requests checks sign-in. `read_url` opens only public addresses, and in the chat only links from the conversation. Keys on messages and one run per item stop duplicates.
- **Alerts.** An hourly check messages operations if over 10% of the hour's calls failed, out of at least 10, or if 24 hours' spend passed $5 (`ALERT_DAILY_DOLLARS`): at most one failure alert an hour and one spend alert a day.

**When a service is down**

| Service       | What happens                                                                                                      |
| ------------- | ----------------------------------------------------------------------------------------------------------------- |
| Voyage        | Search falls back to matching words                                                                               |
| Cohere        | The voice line says it couldn't make that out; typing still works                                                 |
| Anthropic     | Each task moves to Gemini, within its free tier's limits; with Gemini down too, only the request form still works |
| **Postgres**  | **No fallback.** Requests can't be read or saved, and the chat answers 503                                        |
| **Neon Auth** | **No fallback.** Everyone counts as signed out                                                                    |
| **Inngest**   | **No fallback.** Inbox uploads are refused and can be sent again; direct uploads still work                       |

**What's missing**, each a proposed backlog item:

- **Circuit breaker:** stop calling a failing service for a while. Today every call tries the failing model first.
- **Response cache:** answer a repeated question without paying again. Only the prompt and tool definitions are cached today.
- **Server-side transcripts:** keep conversations across devices, and let a bad answer be looked into.

## The code in detail

How the pieces connect. Solid arrows run on Vercel; the dotted Qwen path and everything under "Local machine only" never run in the deployed app. A voice call and `POST /api/intake` file a request through `intake.ts`, where a model picks its team, priority and title; the form and `POST /api/requests` save what the person chose, a document is filed by `documents.ts`, and the chat files none.

```mermaid
flowchart TB
  subgraph Clients["Clients"]
    Browser["Browser (signed-in employee)"]
    Visitor["Public visitor"]
    Terminal["Terminal: pnpm chat / scrape / browse / video / extract / eval / knowledge:index"]
    ClaudeCode["Claude Code (.mcp.json)"]
  end

  subgraph Vercel["Vercel"]
    Site["site/ (workbot-site)<br/>public landing page"]

    subgraph App["WorkBot app (Next.js App Router)"]
      Proxy["proxy: session-cookie redirect"]
      Auth["lib/auth.ts<br/>Neon Auth · AUTH_ALLOWED_EMAILS · ADMIN_EMAILS<br/>requireUser / requireAdmin"]
      RateLimit["lib/rate-limit.ts"]

      subgraph Pages["Pages (Server Components)"]
        PReq["/requests · /requests/new · /requests/[id] · edit"]
        PChat["/chat"]
        PVoice["/voice"]
        PKnow["/knowledge · /policies (public)"]
        PAdmin["/admin · overview · inbox · traces · prompts · assistant · settings"]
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
      end

      subgraph Core["Domain libs (src/lib)"]
        Chat["chat.ts · reply.ts · context.ts<br/>memory.ts · conversations.ts"]
        Tools["tools.ts: customerTools / employeeTools<br/>knowledge-tools.ts: find · ls · cat · grep"]
        Intake["intake.ts → team, priority, title"]
        Investigate["investigate.ts<br/>research analyst + specialists"]
        Research["research.ts · web.ts · scrape.ts"]
        ResearchAgent["research-agent.ts<br/>one agent for 3 frameworks"]
        Docs["documents.ts: ingest<br/>extract.ts · document-model.ts<br/>classify → fittingKind → toRequest"]
        Video["video.ts: ffmpeg frames → notes → timeline"]
        Voice["voice-model.ts (reducer) · voice.ts<br/>recorder.ts (client)"]
        Transcribe["transcribe.ts: ffmpeg → 16 kHz FLAC"]
        Knowledge["knowledge.ts · embeddings.ts<br/>content/knowledge"]
        Providers["routing.ts: task → model<br/>providers.ts · models.ts · catalog.ts"]
        Analytics["analytics (PostHog events)"]
        Prompts["prompts.ts: promptOf<br/>versions · split"]
        Tracing["tracing.ts: withTrace · traced<br/>traceSummary"]
      end

      subgraph Inngest["src/inngest"]
        IClient["client.ts (workbot)"]
        IEvents["events.ts: document/received<br/>document/reviewed · reminders/requested"]
        IFuncs["functions.ts: document-approval · reminders · watch<br/>inbox.ts · notify.ts"]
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
    Neon[("Neon Postgres + pgvector<br/>requests · notes · memories · memory_resets<br/>chunks · reports · recordings · documents · rate_limits<br/>inbox · notifications · traces · prompts")]
    Anthropic["Anthropic API"]
    Gemini["Gemini API"]
    Cohere["Cohere cohere-transcribe-2.0"]
    Voyage["Voyage voyage-3.5 embeddings"]
    PostHog["PostHog"]
    InngestCloud["Inngest Cloud"]
    Web["Public web"]
  end

  Visitor --> Site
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
  IFuncs --> Docs
  IFuncs --> Neon
  IFuncs -- "watch" --> Tracing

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
