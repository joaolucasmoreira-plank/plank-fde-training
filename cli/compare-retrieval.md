# Top-5 retrieval vs the investigation agent

The graded results of `pnpm compare:retrieval`, run on 2026-12-24 against the local index, after WB-171 replaced the research analyst and its specialist with one agent. Both approaches ran on `claude-haiku-5-5`, the agent with no web. The questions and the facts each answer must give are in `cli/retrieval.ts`.

**The rule.** An answer is correct if it gives every expected fact and claims nothing the documents contradict. An answer that says the documents don't cover something they do cover counts as wrong.

## Results

Top-5 got **7 of 10** right, and the agent got **8 of 10**. That is one run of each, so a difference of 1 answer is within chance.

| #   | Question                                                                              | Top-5 | Agent |
| --- | ------------------------------------------------------------------------------------- | ----- | ----- |
| 1   | How much can a support agent refund without approval?                                 | ✅    | ❌    |
| 2   | How fast is the first response to an urgent ticket, and what counts as urgent?        | ✅    | ✅    |
| 3   | What should I do if I click a suspicious link?                                        | ❌    | ✅    |
| 4   | My laptop was stolen: what do I do in the first hour, and how do I get a replacement? | ❌    | ✅    |
| 5   | How long can I work from another country, and which hours must I still be available?  | ✅    | ✅    |
| 6   | What's the hotel limit on a business trip, and who approves the trip?                 | ✅    | ✅    |
| 7   | How much is the learning budget, and how do I claim a course I paid for?              | ✅    | ✅    |
| 8   | How long do I have to submit an expense, and when is it paid?                         | ✅    | ✅    |
| 9   | Which incidents need a postmortem, and by when must it be shared?                     | ✅    | ❌    |
| 10  | What checks does a new vendor go through before we pay their first invoice?           | ❌    | ✅    |

## The questions one approach got wrong

- **1. Refund limits: agent wrong.** It gave both limits, $200 in refunds and $300 in store credit, each "per order". Then it said the sources don't say "whether the $200 and $300 limits are per refund or cumulative across the order", which "per order" settles.
- **3. Clicking a suspicious link: top-5 wrong.** Its answer came from the security FAQ, which only says to report the click and the email. It missed the 2 steps only `it/reporting-phishing` gives: change the password of any account you typed in, and disconnect the laptop if a file did something unexpected. The agent read that guide and gave all 3 steps.
- **4. Stolen laptop: top-5 wrong.** It missed the police report and its number, which `it/lost-or-stolen-devices` asks for. The agent read the whole document.
- **9. Postmortems: agent wrong.** It gave both facts, then said the sources "don't say how the SEV1/SEV2 classification is decided". `policies/incident-response` defines each level and says the incident lead confirms it. The agent never opened that document.
- **10. A new vendor's checks: top-5 wrong.** Its chunks held the guide's introduction and last steps but not the checks, and it said so: "The passages don't list the individual checks."

Top-5's 3 wrong answers have one cause: it can only answer from the 5 chunks it gets. Both of the agent's come from its notes on what the sources leave open, not from its facts: it gave every expected fact on all 10 questions. The analyst's one wrong answer on 2026-12-15, question 8, had the same cause.

3 more agent answers came close, and count as correct because they hedge rather than contradict. Question 2 says the source covers only the first reply and doesn't say what follows a missed target, where the policy also asks for daily updates and says the lead reassigns tickets when a target is about to slip. Question 7 leaves open whether a course over the remaining budget can be partly claimed, right after saying that spend over $1,000 isn't reimbursed. Question 9 also says no deadline is set for sharing the postmortem, only for finishing it. Top-5 says that too, and the guide does put the 5 days on the postmortem, not on the post in #incidents.

## Cost

|       |  Tokens |      In |    Out | Dollars |
| ----- | ------: | ------: | -----: | ------: |
| Top-5 |  10,009 |   6,138 |  3,871 | $0.0025 |
| Agent | 148,813 | 137,570 | 11,243 | $0.0099 |

The agent used **15×** the tokens of top-5 and 4× the dollars, down from 26× and 15× for the analyst and its specialist. Each top-5 answer took 782–1,347 tokens, and the agent 10,861–18,885.

## The trade-off

Top-5 is cheap and right when the 5 chunks hold the whole answer. The agent looks further, so it gave every expected fact, for about $0.0007 more a question. Its weak spot is still the open points: without them it would have scored 10 of 10 here.

The analyst and its specialist scored 9 of 10 on 2026-12-15, one answer more than the agent. That is within chance too, and on the 17 questions scored side by side the two designs tied: see [What delegation costs](../docs/architecture.md#what-delegation-costs).

## Searches that fell back to words

Voyage's free tier allows 3 requests a minute, and no payment method is set up. Most searches were refused with a 429 and matched words instead.

- **Top-5:** 3 of 10 searches compared meanings (questions 1, 8 and 9); 7 matched words.
- **Agent:** 3 of its 15 `find` calls compared meanings; 12 matched words.

All 3 questions top-5 got wrong searched by words. A search by meaning might have ranked the missing sections higher, so these results understate top-5 somewhat. The agent recovers from a weaker search by reading documents with `cat`.
