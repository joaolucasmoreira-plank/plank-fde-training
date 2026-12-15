# Top-5 retrieval vs the investigation agent

The graded results of `pnpm compare:retrieval` (WB-96), run on 2026-12-15 against the local index (241 chunks, all embedded with voyage-3.5). Both approaches ran on `claude-haiku-5-5`. The questions and the facts each answer must give are in `cli/retrieval.ts`.

**The rule.** An answer is correct if it gives every expected fact and claims nothing the documents contradict. An answer that says the documents don't cover something they do cover counts as wrong.

## Results

Top-5 got **7 of 10** right, and the agent got **9 of 10**.

| #   | Question                                                                              | Top-5 | Agent |
| --- | ------------------------------------------------------------------------------------- | ----- | ----- |
| 1   | How much can a support agent refund without approval?                                 | ✅    | ✅    |
| 2   | How fast is the first response to an urgent ticket, and what counts as urgent?        | ✅    | ✅    |
| 3   | What should I do if I click a suspicious link?                                        | ❌    | ✅    |
| 4   | My laptop was stolen: what do I do in the first hour, and how do I get a replacement? | ❌    | ✅    |
| 5   | How long can I work from another country, and which hours must I still be available?  | ✅    | ✅    |
| 6   | What's the hotel limit on a business trip, and who approves the trip?                 | ✅    | ✅    |
| 7   | How much is the learning budget, and how do I claim a course I paid for?              | ✅    | ✅    |
| 8   | How long do I have to submit an expense, and when is it paid?                         | ✅    | ✅    |
| 9   | Which incidents need a postmortem, and by when must it be shared?                     | ✅    | ❌    |
| 10  | What checks does a new vendor go through before we pay their first invoice?           | ❌    | ✅    |

Question 8 asks for both deadlines: 30 days from spending the money, and the 3rd working day of the next month for that month's claims. This fact was added after the run, and both answers already gave it, so their grades stand.

## The questions one approach got wrong

- **3. Clicking a suspicious link: top-5 wrong.** Its 5 chunks came from the security FAQ, which only says to report the click in #security. It missed the 2 steps that only the phishing guide gives: change the password of any account you typed in, from the password manager, and disconnect the laptop if an opened file did something unexpected. The agent read `it/reporting-phishing` and gave all 3 steps.
- **4. Stolen laptop: top-5 wrong.** It missed the police report and its number. It also said "the passages don't say whether you need to file a police report", but `it/lost-or-stolen-devices` does. The agent read the whole document and gave it.
- **9. Postmortems: agent wrong.** Its answer to the question was right: every SEV1 and SEV2, within 5 working days of the incident closing. But its open points said "the documents don't define how SEV1, SEV2 and SEV3 are assigned", and the incident response policy does define them. The agent never read that policy, and said so. Under the rule that's a wrong answer, even though the claim is outside what was asked. Top-5 gave both facts.
- **10. Vendor checks: top-5 wrong.** Its 5 chunks held the vendor policy's opening and the manual's payment steps, but not the checks themselves. It said "the passages don't list the specific checks … the vendor onboarding policy isn't included here". The agent read `policies/vendor-onboarding` and listed all 4 checks, then the payment-system rule.

Every wrong answer came from the same cause. Top-5 can only answer from the 5 chunks it gets, and when the needed section isn't among them it says so or leaves a fact out. The agent reads whole documents, so it gives fuller answers, but its longer "what the sources leave open" notes can claim a gap that isn't there.

## Cost

|       |  Tokens |      In |    Out | Dollars |
| ----- | ------: | ------: | -----: | ------: |
| Top-5 |   9,798 |   6,152 |  3,646 | $0.0024 |
| Agent | 206,605 | 190,007 | 16,598 | $0.0273 |

The agent used **21×** the tokens of top-5, and 11× the dollars: most of its tokens are input, because each step re-sends the conversation so far. Each top-5 answer took 790–1,260 tokens and the agent 17,000–26,000.

## The trade-off

Top-5 is cheap and right when one or two chunks hold the whole answer (7 of 10 here). It fails when the answer spreads over a section the search ranked 6th or lower, and it can't look further. The agent buys 2 more right answers for about $0.0025 more a question, and costs 20× the tokens on the 7 questions top-5 already got right. Starting with top-5 and handing the question to the agent only when top-5 says the passages don't cover something would have caught questions 4 and 10. It wouldn't have caught question 3, where top-5 sounded complete.

## Searches that fell back to words

Voyage's free tier allows 3 requests a minute, and no payment method is set up. The first few searches compared meanings, and most later ones were refused with a 429 and matched words instead. Each pair prints how its searches ran.

- **Top-5:** 3 of 10 searches compared meanings (questions 1, 6 and 7); 7 matched words.
- **Agent:** 6 of its 19 `find` calls compared meanings; 13 matched words.

Of the 3 questions top-5 got wrong, all 3 searched by words (3, 4 and 10). A search by meaning might have ranked the missing sections higher, so these results understate top-5 somewhat. The agent recovers from a weaker search by reading whole documents with `cat`, so the fallback hurts it less.
