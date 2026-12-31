# WorkBot

WorkBot takes in a company's internal requests, sends each to the right team, and answers questions from the company's own documents. The people who use it are the customer's employees.

## Surfaces in the app

| Surface                      | Who uses it         | What it does                                                                                                                                                                                                                                                     |
| ---------------------------- | ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Requests, `/requests`        | Signed-in employees | Lists requests. Agents and admins also file one from a [form](../../src/app/requests/new/page.tsx) or a [document](../../src/lib/documents.ts). [A request's page](../../src/app/requests/[id]/page.tsx) also runs research and reads screen recordings for them |
| Chat, `/chat`                | Agents and admins   | Answers from the company's documents and WorkBot's requests, with [the tools that read](../../src/lib/tools.ts). Admins can also ask about GitHub's tickets and contacts                                                                                         |
| Voice, `/voice`              | Agents and admins   | A [call](../../src/lib/voice.ts) that asks at most 2 questions, then files a request                                                                                                                                                                             |
| Knowledge base, `/knowledge` | Signed-in employees | Shows [all 5 sections](../../src/app/knowledge/page.tsx) of the company's documents                                                                                                                                                                              |
| Policies, `/policies`        | Anyone              | The [policies section](../../src/lib/policies.ts) alone, with no sign-in                                                                                                                                                                                         |
| Dashboards, `/dashboards`    | Agents and admins   | [Builds a screen](../../src/lib/generate.ts) from a description and live request data                                                                                                                                                                            |
| Settings, `/settings`        | Signed-in employees | Shows [what WorkBot remembers](../../src/components/memory-list.tsx) about you, and forgets it                                                                                                                                                                   |
| Admin, `/admin`              | Admins              | [Overview, document inbox, traces, prompts, assistant, users and settings](../../src/components/admin-nav.tsx)                                                                                                                                                   |

[`src/lib/auth.ts`](../../src/lib/auth.ts) decides who is signed in. Each person is a viewer, an agent or an admin, and [Access levels](../../docs/architecture.md#access-levels) says what each can do.

## Surfaces outside the app

- **API:** the routes under [`src/app/api`](../../src/app/api/AGENTS.md) serve the app's own screens, signed-in callers and the workflow engine.
- **Terminal:** the programs in [`cli/`](../../cli/AGENTS.md) are for us, the people who build WorkBot. They run on our machines, never in the deployed app.
- **MCP servers:** [`.mcp.json`](../../.mcp.json) gives our coding agents read-only access to the database and the product's events.
- **Public site:** [`site/`](../../site/AGENTS.md) is one static page that tells visitors what WorkBot does.

## What WorkBot does not do

- **It doesn't approve or promise anything.** The [chat's prompt](../../src/lib/system-prompt.ts) says so. Decisions stay with the teams.
- **The chat doesn't file requests.** Its [tools](../../src/lib/tools.ts) only read and calculate, at every level: it files no ticket and saves no note. Use the form, a document or a voice call. The assistant at `/admin/assistant` can prepare a GitHub ticket or comment, which [an admin sends](../../docs/integrations.md).
- **The chat shows nothing the pages hide.** Each tool [checks the person's level](../../docs/architecture.md#tools), so an agent gets no GitHub ticket or contact.
- **It doesn't send email or chat messages.** Notifications go to [an outbox](../../src/lib/notify.ts) that no integration sends from yet.
- **It doesn't pay, refund or book.** An invoice becomes [a request for finance](../../src/lib/documents.ts), and a person pays it.
- **It doesn't keep the video of a recording.** It keeps only [the notes and timeline](../../src/lib/recordings.ts).
- **It doesn't browse with a real browser in production.** The [browser agent](../../src/lib/browser-agent.ts) runs only on our machines (D10 in [the decisions](../architecture/decisions.md)).
