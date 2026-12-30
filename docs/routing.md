# Model routing

Every routed model call names a task, and one table, in [`content/defaults.json`](../content/defaults.json), gives the task its models in order. A customer's file can replace a task's models: [the order](architecture.md#customers). This page has the reason for each row and the measurements behind them. The choice of a table, and of Google, is D16 in [the decisions](../brain/architecture/decisions.md).

A route is a provider and a size, such as `anthropic/small`:

| Provider  | Small                   | Large               |
| --------- | ----------------------- | ------------------- |
| Anthropic | `claude-haiku-5-5`      | `claude-sonnet-5-5` |
| Google    | `gemini-3.5-flash-lite` | `gemini-3.8-flash`  |

## The routes

| Task        | Used for                                          | First             | Then              | Last           | Why                                                                                                                                                                                                                            |
| ----------- | ------------------------------------------------- | ----------------- | ----------------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `chat`      | Web chat replies                                  | `anthropic/small` | `anthropic/large` | `google/small` | Measured: Haiku scores the same as Sonnet, for about a 16th of the cost, and answers sooner.                                                                                                                                   |
| `generate`  | Dashboards, drafted eval cases and proposed rules | `anthropic/large` | `anthropic/small` | `google/large` | Not measured. One call writes the whole page as JSON that has to fit the catalog, and nothing corrects it after. A rule is written rarely and then runs on every record.                                                       |
| `research`  | Investigations                                    | `anthropic/small` | `anthropic/large` | `google/small` | Haiku alone scored 1.00 on 17 questions, against 0.99 for Sonnet alone and 0.98 for Sonnet with 2 Haiku specialists, all within noise, for a 17th and an 11th of the cost: [the table](architecture.md#what-delegation-costs). |
| `summarize` | Conversation summaries                            | `anthropic/small` | `anthropic/large` | `google/small` | Not measured. Short text from text it was given, which people never read.                                                                                                                                                      |
| `extract`   | Document records, facts to remember               | `anthropic/small` | `anthropic/large` | `google/small` | Measured: Haiku gets 99% of fields right against 100%, for about a 19th of the cost. Doubtful fields go to a person.                                                                                                           |
| `triage`    | Intake, voice line, telling a document's kind     | `anthropic/small` | `anthropic/large` | `google/small` | Measured: Haiku missed half a point on 2 of 24 answers and Sonnet on none, too few to tell them apart. A wrong team or priority is easy to correct.                                                                            |
| `read`      | Web pages, screenshots, recordings                | `anthropic/small` | `anthropic/large` | `google/small` | Not measured. It makes the most calls, one per step or group of frames, so the price counts most.                                                                                                                              |
| `judge`     | Scoring answers in `pnpm eval` and `pnpm routes`  | `anthropic/large` | `anthropic/small` | `google/small` | So the chat's model doesn't grade its own answers. Measured against a person: it agrees about as often as Haiku, for about 4 times the cost of a chat eval.                                                                    |

Claude's other size comes before Google in every row, because Google's free tier may use what it's sent.

## The measurements

`pnpm routes --runs 2` on 2026-12-23, on the first, smaller sets of cases. The sets have since grown to 30 or more a task, with harder ones, so a new run's scores can't be compared with these. The Claude calls cost $0.83, the judge's included, and took a minute; Gemini's took 15, because its free tier limits calls per minute.

| Task    | Route           | Score      | SD   | $/case  | p95 ms | Calls |
| ------- | --------------- | ---------- | ---- | ------- | ------ | ----- |
| chat    | anthropic/small | 0.99       | 0.02 | $0.0005 | 2599   | 62    |
| chat    | anthropic/large | 0.99       | 0.03 | $0.0082 | 3409   | 60    |
| chat    | google/small    | 0.96       | 0.10 | $0.0017 | 5469   | 84    |
| chat    | google/large    | too slow   |      |         |        |       |
| extract | anthropic/small | 0.99       | 0.05 | $0.0008 | 3233   | 72    |
| extract | anthropic/large | 1.00       | 0.00 | $0.0142 | 4392   | 72    |
| extract | google/small    | 0.99       | 0.05 | $0.0016 | 8873   | 89    |
| extract | google/large    | overloaded |      |         |        |       |
| triage  | anthropic/small | 0.96       | 0.14 | $0.0002 | 1666   | 24    |
| triage  | anthropic/large | 1.00       | 0.00 | $0.0027 | 2238   | 24    |
| triage  | google/small    | 1.00       | 0.00 | $0.0002 | 3564   | 25    |
| triage  | google/large    | too slow   |      |         |        |       |

- **Score** is from 0 to 1. Chat: the `judge` task's model grades 12 questions against written criteria. Extraction: the share of checked fields that are right on 18 documents, and 0 when the kind is wrong. Triage: half for the team and half for the priority, on 12 messages. Each case ran twice.
- **$/case and p95** cover only the measured model's calls, never the judge's. A chat answer is 2 or 3 calls and a document 2, so a case takes longer than its p95. Gemini's dollars are the paid prices, which nobody is billed.
- **Calls** counts failed ones too, such as those Gemini turned away before a retry worked.
- **"too slow", "overloaded" and "free limit reached"** mean a route that couldn't be measured: an answer passed its time limit, or Google still turned the call away after the retries. The limit includes the short waits that keep a chat answer's later calls, and any retry, under Google's calls per minute.

**How to read it**

- **Haiku is good enough where it comes first.** On all 3 tasks the gap to Sonnet is 0.04 or less, and Sonnet costs 16 to 19 times as much a case.
- **The sets are too easy to rank the models.** Nearly every score is close to 1, so a tie here doesn't show they're equal on harder work. With 24 scored answers and an SD of 0.14, a mean is off by about 0.03 either way. The chat's judge was Haiku itself then, and is Sonnet now. Look again when the sets have harder cases.
- **The small Gemini is a fair last resort.** It scored about the same, only slower.
- **The large Gemini isn't one we can count on.** On the free tier it answered none of these calls: every one was turned away or timed out. It's the last route of `generate`, so with Anthropic down that one may well fail. Its free tier also stops at 20 calls a day, fewer than any of these evals makes in 2 runs.
- **A second run of Gemini alone**, later the same day, agrees. The small model scored 0.93 on chat, 0.99 on extraction and 1.00 on triage. The large one read "free limit reached" on all 3, again without one answer.

## The judge against a person

`pnpm eval:calibrate` on 2026-12-23: a person scored 20 chat replies, about half of them from a weak prompt, and each judge scored the same ones.

| Judge             | Within 0.25 of the person | Average offset |
| ----------------- | ------------------------- | -------------- |
| `anthropic/large` | 14 of 20                  | 0.12 lower     |
| `anthropic/small` | 15 of 20                  | 0.11 lower     |

- **The two are tied.** Sonnet comes first because the chat runs on Haiku, not because it judged better here. That choice is D17 in [the decisions](../brain/architecture/decisions.md).
- **The judge is the stricter one.** Sonnet scored lower in all 6 disagreements, mostly on replies that were sensible but missed the facts, so read a middling score as a missing fact before anything else.
- **It's a small check.** One person scored 20 replies once, so it can catch a judge that's badly off, not rank two good ones.

## How the providers differ

| What               | Anthropic                                               | Google                                                                                                     |
| ------------------ | ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| What we pay        | Each token                                              | Nothing, on the free tier. Traces show the paid prices, to compare                                         |
| What it's sent     | Goes to our paid account                                | May be used to improve Google's products and read by people, so never a real customer's                    |
| Limits             | None met so far                                         | Per model: 15 calls a minute on the small one and 5 on the large, on 2026-12-23, and 20 a day on the large |
| Prompt cache       | Asked for, on the chat's prompt and tools and on agents | We ask for none                                                                                            |
| Thinking           | Left at the model's default                             | Set to the least each model takes, since it counts against the output limit                                |
| Model in an answer | Named                                                   | Not named, so our code stamps it, and the call is priced right                                             |
| Key                | `ANTHROPIC_API_KEY`, starting with `sk-ant-`            | `GEMINI_API_KEY`, no documented format, so only a key that starts with `sk-` is refused                    |

## The layer

`modelFor(task)` returns the task's models as one, so a caller can't tell which answered. Each model on its own is `modelOf(route)`, wrapped so each request is saved as a trace. A fallback whose key is missing, or looks like another provider's, is left out. On the first route that's a mistake to show, so the call fails, and no key is ever sent to the wrong provider.

`ROUTES` puts another route first, such as `ROUTES=chat=google/small`, with the task's others behind it, whether they're the defaults or the customer's. A pair it doesn't know stops the build.

### A model that fails

The call goes to the next model after a rate limit, a server error or a failed connection, never after a refusal, a bad request, a wrong key or a time limit, which covers all the models together. A streamed reply moves on only before its first words. When every model fails, the AI SDK tries them all again, twice more by default. Each call starts at the first model again, so one chat reply can use two models. An agent's dollar limit can be passed by one step when a dearer model takes over.

To rehearse it, `OUTAGE` names providers or models that fail with no request made, such as `OUTAGE=claude-haiku-5-5` or `OUTAGE=anthropic,google`. `/admin/traces` shows each failed call and the one that answered, and costs count the model that answered.

## What the person sees

- **One model is down:** the answer, a little later. Nothing says another model wrote it.
- **All are down:** the chat keeps their message and says "WorkBot cannot reach its model right now. Try again in a minute.", with a Retry button.
- **A reply breaks off partway:** the words so far, then an error with Retry. Another model doesn't finish it.

## With an OpenAI key

Setting `OPENAI_API_KEY` changes nothing today: no route names OpenAI. It would take the AI SDK's OpenAI provider, a small and a large model with their prices, the key in `src/lib/config.ts` and in `src/lib/routing.ts`, and its pace in `cli/routes.ts`. Then `pnpm routes --provider openai` would measure it, with no change to the evals. It would be paid, so what it's sent wouldn't depend on a free tier's terms or limits, which would make it a better last resort than Google for real customers' data. Check OpenAI's own terms first.
