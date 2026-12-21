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
  App --> Auth
  App --> Voyage
  App --> Cohere
  App --> PostHog
  App --> Pages
  CLI --> DB
  CLI --> Claude
  CLI -.-> Qwen
  CLI --> Voyage
  CLI --> Pages
```

The terminal runs the same modules as the app, on the engineer's machine. Qwen and the browser agent run only there.

## Agents

An agent here is a model that chooses its next step, or a chain of model calls that does one job.

| Agent                         | Pattern                                                            | Model                                                      | Tools                                                                                                                                                                         | A run ends                                                         |
| ----------------------------- | ------------------------------------------------------------------ | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Web chat                      | One agent with a tool loop                                         | `CHAT_MODEL`, Haiku by default                             | `find`, `ls`, `cat` and `grep` over the FAQ and policies, a calculator, `read_url`                                                                                            | When it answers, or after 8 steps                                  |
| Research analyst              | Orchestrator, with 2 specialists as its tools                      | On a request's page, `CHAT_MODEL`; in the terminal, Sonnet | `ask_knowledge_base`, `ask_web`, `write_report`                                                                                                                               | At the report, 15 steps, $0.50 or 5 minutes (4 on the page)        |
| Knowledge and web specialists | Tool loop                                                          | Haiku                                                      | Knowledge: the 4 above, over all 5 sections. Web: `read_url`, `web_search` if a Brave key is set (none is today), and in the terminal the browser agent. Both: `save_finding` | When it answers, or at 8 steps, $0.20 or 90 seconds                |
| Browser agent (terminal)      | Loop of one screenshot, one action                                 | Haiku                                                      | Click, type, press, scroll, go to a page, wait                                                                                                                                | At `done`, `give_up`, 10 steps by default or 5 minutes             |
| Research chain (terminal)     | Fixed chain: plan, gather, notes, answer                           | Haiku plans; Sonnet takes notes and answers                | None: code gathers the sources                                                                                                                                                | After its fourth step                                              |
| Reply pipeline (terminal)     | Claude Agent SDK orchestrator over a researcher, writer and editor | Haiku researches; Sonnet does the rest                     | Knowledge search and the 3 subagents                                                                                                                                          | On approval, after 2 revisions, or at 30 turns, $0.50 or 5 minutes |

Each pattern has the fewest moving parts its task allows. A chat question needs an unknown number of lookups, so one loop is enough. An investigation reads many pages, so specialists read them and the analyst sees only the findings. A web page with no API can only be seen, one screenshot at a time. The research chain's steps never change, so code orders them. A customer reply needs a second reader, so an editor may send it back twice, and code, not the prompt, refuses a reply without citations or approval.

Everything else is **fixed model calls** that choose no tools, on Haiku. Intake, document classification, extraction and memory take one call each, with a schema. A voice turn takes up to two, a recording one per 8 frames plus one to merge them, and a conversation summary is one call for plain text. Generated dashboards use `CHAT_MODEL`.

**Prices** per million tokens, from `src/lib/models.ts`:

| Model               | Input | Output | Notes                                                  |
| ------------------- | ----- | ------ | ------------------------------------------------------ |
| `claude-haiku-5-5`  | $0.10 | $0.50  | $0.50 and $2.50 when the prompt is over 100,000 tokens |
| `claude-sonnet-5-5` | $2    | $10    | 20 times Haiku's base price                            |
| `qwen3.5:9b`        | $0    | $0     | Terminal only                                          |

Tokens read from the prompt cache cost a tenth of the input price on Haiku and a twentieth on Sonnet. Reading an email into a record costs about $0.0005, and a browser step about $0.0003.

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

- **Haiku by default**, over Sonnet everywhere. Price: weaker answers on hard questions; Sonnet costs 20 times as much.
- **Our own agent loop**, over a framework. Price: we maintain it; it stops on dollars and time.
- **Postgres for vectors and rate limits**, over a vector store and Redis. Price: one outage stops everything, and each limited call costs a query.
- **Conversations in the browser**, over a server table. Price: they don't follow a person to another device, and support can't read them.
- **A person reviews doubtful inbox documents**, over filing everything. Price: up to 3 days' delay.
- **Prompt versions in the database**, over code only. Price: the live prompt isn't in git, and the chat can't answer without the database.
- **Traces without text**, over full logs. Price: a bad answer can't be replayed.

## Reliability

**What exists**

- **Limits.** Per person: 20 chat and voice turns every 5 minutes; every 10 minutes, 10 new requests, 20 generated dashboards, 30 voice clips, 5 investigations and 5 recordings. Agents also stop on steps, and some on dollars and time. Reading a recording stops at 240 seconds.
- **Retries.** The app's model calls retry twice, and intake and voice once. Extraction gets 3 tries to fit its schema. Each workflow step retries 3 times; then a document not yet stored, rejected or expired is marked `failed`.
- **Guards.** Every page and route that reads or changes requests checks sign-in. `read_url` opens only public addresses, and in the chat only links from the conversation. Keys on messages and one run per item stop duplicates.
- **Alerts.** An hourly check messages operations if over 10% of the hour's calls failed, out of at least 10, or if 24 hours' spend passed $5 (`ALERT_DAILY_DOLLARS`): at most one failure alert an hour and one spend alert a day.

**When a service is down**

| Service       | What happens                                                                                 |
| ------------- | -------------------------------------------------------------------------------------------- |
| Voyage        | Search falls back to matching words                                                          |
| Cohere        | The voice line says it couldn't make that out; typing still works                            |
| **Anthropic** | **No fallback.** Chat, intake, voice and document reading fail; the request form still works |
| **Postgres**  | **No fallback.** Requests can't be read or saved, and the chat answers 503                   |
| **Neon Auth** | **No fallback.** Everyone counts as signed out                                               |
| **Inngest**   | **No fallback.** Inbox uploads are refused and can be sent again; direct uploads still work  |

**What's missing**, each a proposed backlog item:

- **Model fallback chain:** try a second model or provider when the first fails.
- **Circuit breaker:** stop calling a failing service for a while.
- **Response cache:** answer a repeated question without paying again. Only the prompt and tool definitions are cached today.
- **Server-side transcripts:** keep conversations across devices, and let a bad answer be looked into.
