# Top-5 retrieval vs the research analyst

**The agent has changed since.** WB-171 replaced the analyst and its specialist with one agent, so the Agent column grades the old design. The scores of both are in [`docs/architecture.md`](../docs/architecture.md#what-delegation-costs).

The graded results of `pnpm compare:retrieval`, run on 2026-12-15 against the local index (241 chunks, all embedded with voyage-3.5), after WB-101 replaced the single investigation agent with the research analyst and its knowledge specialist. Both approaches ran on `claude-haiku-5-5`: the analyst and its specialist both use it here, with no web. The questions and the facts each answer must give are in `cli/retrieval.ts`.

**The rule.** An answer is correct if it gives every expected fact and claims nothing the documents contradict. An answer that says the documents don't cover something they do cover counts as wrong.

## Results

Top-5 got **8 of 10** right, and the agent got **9 of 10**.

| #   | Question                                                                              | Top-5 | Agent |
| --- | ------------------------------------------------------------------------------------- | ----- | ----- |
| 1   | How much can a support agent refund without approval?                                 | ✅    | ✅    |
| 2   | How fast is the first response to an urgent ticket, and what counts as urgent?        | ✅    | ✅    |
| 3   | What should I do if I click a suspicious link?                                        | ❌    | ✅    |
| 4   | My laptop was stolen: what do I do in the first hour, and how do I get a replacement? | ❌    | ✅    |
| 5   | How long can I work from another country, and which hours must I still be available?  | ✅    | ✅    |
| 6   | What's the hotel limit on a business trip, and who approves the trip?                 | ✅    | ✅    |
| 7   | How much is the learning budget, and how do I claim a course I paid for?              | ✅    | ✅    |
| 8   | How long do I have to submit an expense, and when is it paid?                         | ✅    | ❌    |
| 9   | Which incidents need a postmortem, and by when must it be shared?                     | ✅    | ✅    |
| 10  | What checks does a new vendor go through before we pay their first invoice?           | ✅    | ✅    |

## The questions one approach got wrong

- **3. Clicking a suspicious link: top-5 wrong.** Its chunks came from the security FAQ, which only says to report the click in #security and the email with the "Report phishing" button. It missed the 2 steps only the phishing guide gives: change the password of any account you typed in, from the password manager, and disconnect the laptop if an opened file did something unexpected. The specialist read `it/reporting-phishing` and the analyst gave all 3 steps.
- **4. Stolen laptop: top-5 wrong.** It missed the police report and its number, and said "the passages don't say whether you need to take any other steps, such as filing a police report", but `it/lost-or-stolen-devices` does. The specialist read the whole document and saved it as a finding.
- **8. Expenses: agent wrong.** Its answer gave every fact, including that a claim filed after the 3rd working day is still paid but counts towards the next month, from `manuals/closing-the-month`. Then its open points said the documents "do not say whether the 3rd-working-day deadline is a hard cutoff or only determines which month a claim counts towards", which that same manual answers, as its own answer had. Under the rule that's a wrong answer. Top-5 gave both facts.

Two more agent answers came close: question 4 lists "whether you are eligible for a replacement after theft" as open, though the device guide says IT sends one, and question 9 says the sources set out no process for changing severity, where the incident call manual only says to change it "as soon as the picture changes". Both hedge rather than contradict, so they count as correct.

On the previous run (the single agent, WB-96), the agent got question 9 wrong by claiming the documents don't define the SEV levels. This time the specialist read `policies/incident-response`, and the report gives the definitions. Top-5 got question 10 right this time, where its chunks had missed the checks before: the same question can land either way on a search that falls back to words.

Every wrong answer still comes from the same cause. Top-5 can only answer from the 5 chunks it gets, and when the needed section isn't among them it leaves a fact out or says the passages don't cover it. The analyst's "what the sources leave open" notes are where it goes wrong: written by a model that saw only the specialist's summary and findings, they can call open what a document the specialist read already settles.

## Cost

|       |  Tokens |      In |    Out | Dollars |
| ----- | ------: | ------: | -----: | ------: |
| Top-5 |   9,580 |   6,041 |  3,539 | $0.0024 |
| Agent | 252,146 | 226,204 | 25,942 | $0.0356 |

The agent used **26×** the tokens of top-5, and 15× the dollars, up from 21× and 11× for the single agent: each answer is now at least 2 agents' calls, and the analyst re-reads the specialist's answer and findings before it writes. Each top-5 answer took 675–1,327 tokens, and the agent 16,753–43,751.

## The trade-off

Top-5 is cheap and right when one or two chunks hold the whole answer (8 of 10 here). It fails when the answer spreads over a section the search ranked 6th or lower, and it can't look further. The agent buys 1 more right answer (2 gained, 1 lost) for about $0.0033 more a question, and its reports name a source for every claim. Its weak spot is the open points: dropping them, or having the analyst check each one with the specialist, would have saved question 8. Starting with top-5 and handing the question to the agent only when top-5 says the passages don't cover something would have caught question 4. It wouldn't have caught question 3, where top-5 sounded complete.

## Searches that fell back to words

Voyage's free tier allows 3 requests a minute, and no payment method is set up. The first few searches compared meanings, and most later ones were refused with a 429 and matched words instead. Each pair prints how its searches ran.

- **Top-5:** 3 of 10 searches compared meanings (questions 1, 5 and 10); 7 matched words.
- **Agent:** 6 of its 21 `find` calls compared meanings; 15 matched words.

Both questions top-5 got wrong searched by words (3 and 4). A search by meaning might have ranked the missing sections higher, so these results understate top-5 somewhat. The specialist recovers from a weaker search by reading whole documents with `cat`, so the fallback hurts it less.
