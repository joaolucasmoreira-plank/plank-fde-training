# Three agent frameworks compared

WorkBot keeps its own agent loop in the deployed app, and the Claude Agent SDK in the terminal's reply pipeline. This page has the runs behind that choice, which is D15 in [the decisions](../brain/architecture/decisions.md).

We ran one research agent on LangGraph.js, the Claude Agent SDK and the OpenAI Agents SDK. The model (Haiku), the prompt, the 4 tools, the limit of 12 model calls and the 5 questions are the same for all three, from [`src/lib/research-agent.ts`](../src/lib/research-agent.ts).

## The runs

`pnpm frameworks` on 2026-12-22, one run after another, in 3 minutes and 19 seconds for $0.0459:

| Topic    | Framework | Time   | Tool calls | Tokens in (cached) | Tokens out | Cost    | Findings | Documents cited | Ended with |
| -------- | --------- | ------ | ---------- | ------------------ | ---------- | ------- | -------- | --------------- | ---------- |
| vendor   | langgraph | 12.5 s | 17         | 22,266 (0)         | 2,548      | $0.0035 | 9        | 3/4             | report     |
| vendor   | claude    | 13.1 s | 13         | 26,582 (21,181)    | 2,093      | $0.0019 | 5        | 3/4             | report     |
| vendor   | openai    | 14.1 s | 13         | 27,275 (0)         | 2,350      | $0.0039 | 5        | 3/4             | report     |
| theft    | langgraph | 13.4 s | 14         | 25,560 (0)         | 2,352      | $0.0037 | 7        | 1/3             | report     |
| theft    | claude    | 11.8 s | 12         | 19,596 (15,081)    | 1,865      | $0.0016 | 6        | 1/3             | report     |
| theft    | openai    | 14.7 s | 15         | 29,026 (0)         | 2,528      | $0.0042 | 7        | 2/3             | report     |
| parent   | langgraph | 15.4 s | 16         | 25,928 (0)         | 2,797      | $0.0040 | 8        | 2/2             | report     |
| parent   | claude    | 12.8 s | 13         | 26,578 (21,366)    | 1,921      | $0.0018 | 5        | 2/2             | report     |
| parent   | openai    | 14.1 s | 11         | 24,397 (0)         | 2,421      | $0.0037 | 4        | 2/2             | report     |
| incident | langgraph | 14.6 s | 17         | 20,948 (0)         | 2,969      | $0.0036 | 10       | 3/3             | report     |
| incident | claude    | 11.5 s | 12         | 18,376 (13,950)    | 2,094      | $0.0017 | 7        | 3/3             | report     |
| incident | openai    | 14.2 s | 14         | 20,891 (0)         | 2,883      | $0.0035 | 8        | 3/3             | report     |
| leaving  | langgraph | 13.0 s | 17         | 24,096 (0)         | 2,345      | $0.0036 | 7        | 4/4             | report     |
| leaving  | claude    | 11.2 s | 11         | 17,836 (13,670)    | 1,769      | $0.0015 | 5        | 2/4             | report     |
| leaving  | openai    | 12.2 s | 14         | 24,987 (0)         | 2,054      | $0.0035 | 6        | 3/4             | report     |

- langgraph: 5 runs, 13.8 s and 16.2 tool calls per run on average, $0.0184 in total
- claude: 5 runs, 12.1 s and 12.2 tool calls per run on average, $0.0087 in total
- openai: 5 runs, 13.8 s and 13.4 tool calls per run on average, $0.0188 in total

"Documents cited" is how many of the documents listed for the topic the findings name as a source. It shows where an answer came from, not whether it's right.

**How to read it.** Each framework ran each topic once, and the model decides how much to read, so another run gives other numbers. Don't take a small gap in time, tool calls or documents for a difference between frameworks. Our own loop isn't in the table, so nothing here shows that it's faster or cheaper.

- **Cost is the one clear gap.** The Claude Agent SDK cost about half as much on every topic, mostly because it caches the prompt by itself. Without the cache, the same tokens would have cost about $0.016 instead of $0.0087, close to the other two.
- **Not everything is shared.** LangGraph has a plan and a writing step of its own. The OpenAI agents have a few instructions each, and a handoff that takes a model call. The Claude Agent SDK adds a short note about the machine and the date.
- **LangGraph ran in memory**, since the other two save nothing. Saving to Postgres would add to its time.

## What the reports got wrong

The coding agent that built the comparison read all 15 reports against the documents. No one has checked its reading, and it gave no scores.

- **Theft, all three:** none gives the rule that customer data must never be kept on a laptop, or that a leak of it goes to #security at once. Both are in "Data classification", which none of them cites.
- **Theft, Claude:** it says the documents don't mention working abroad. "Remote work" does.
- **Theft, Claude and OpenAI:** they say to report within 1 hour "of noticing it", then say themselves that the documents don't tell when the hour starts.
- **Parent, LangGraph:** it says both deadlines count from the birth or adoption. The 8 weeks' notice counts back from the start of the leave, as its own next lines say.
- **Leaving, OpenAI:** it says the documents don't give the data retention policy. They do, and it didn't read it. Claude didn't either, but says so.
- **Vendor, OpenAI:** it leaves open whether a small, short contract needs Legal. The policy sets the limits, so it doesn't.
- **Vendor, Claude and OpenAI:** they leave out that a manager approves the software request.
- **Sources without a finding:** 2 reports from Claude (parent, theft) and 2 from OpenAI (parent, vendor) cite a document that no saved finding comes from, which the prompt forbids. None from LangGraph does.
- **Incident:** no mistakes found in any of the three.

## What each made easier and harder

### LangGraph.js

- **Easier:** resuming. It saves the state after every step, so a killed run continues from the last one. The other two can't as we built them. The order of the steps is in code, so the report always gets the last call.
- **Harder:** we still wrote the loop, as a graph, with the state's schema and the tool calls. It's the longest of the three, at 331 lines. Resuming safely also took a lock on each run, a lock on creating its tables, and care with runs killed as they started.

### Claude Agent SDK

- **Easier:** the loop, the tools and the prompt cache come ready. It has hooks around each tool call and a limit in dollars, which the reply pipeline uses.
- **Harder:** knowing what it does by itself. It runs a separate program of about 320 MB. Left alone, it sent the model the person's own Claude memory, made an extra call to write a title, and could go past 12 calls after an empty answer. Counting tokens per call meant reading its stream of events. If the 12th answer comes back empty, one more request can still go out.

### OpenAI Agents SDK

- **Easier:** handing off between agents and refusing a question before any model call are both built in. It's the shortest of the three, at 203 lines, and runs Claude through the AI SDK we already use.
- **Harder:** it sends each run to OpenAI unless that's turned off. The handoff must drop Claude's earlier thinking, which the API refuses once the tools change. Its limit counts turns, not dollars.

## The choice

The deployed app keeps [our own loop](../src/lib/agent.ts), and the Claude Agent SDK stays on [the reply pipeline](../src/lib/reply.ts). Two reasons decided it:

1. **No framework did the job clearly better.** All 15 runs wrote a report within 12 calls. The findings cite 13, 11 and 13 of the 16 listed documents, and each framework's reports have mistakes. That's no reason to rebuild an agent that works.
2. **The one clear gap, cost, comes mostly from prompt caching, and our loop already caches.** It marks the prompt and the latest message for Anthropic's cache on every call, so moving wouldn't bring that saving.

What would change it: an agent in the app that must survive a restart partway through. LangGraph is the one to look at then, beside Inngest, which already does this for our workflows (D12).

## Run it again

`pnpm frameworks` prints the table and saves the reports in `.data/frameworks/`, which git ignores. When you update this page, replace the table, its date, the totals in the text and the list of mistakes together: they belong to one set of runs.
