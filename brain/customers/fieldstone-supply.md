# Fieldstone Supply

**Fieldstone Supply is fictional.** It is the example customer we build WorkBot for, so that product choices have someone to answer to. This note is put together from the app's teams, the knowledge base and the tickets we shipped. No real company asked for any of it, and there is no contract, price or deadline behind it.

## Its teams

Requests go to one of 6 teams, set in [`content/customers/fieldstone-supply.json`](../../content/customers/fieldstone-supply.json): Operations, Engineering, Finance, People, IT and Support.

When a document becomes a request, the same file's `filing` picks the team:

- **Finance** gets the invoices;
- **Support** gets the emails that complain or ask something;
- **Operations** gets everything else: other emails, letters, forms and job postings.

Operations is also its `alertTeam`, which gets [the alerts](../../src/inngest/watch.ts) when model calls fail or cost too much.

## Its documents

Its [knowledge base](../../content/knowledge/AGENTS.md) has 52 documents in 5 sections: 8 policies, and 11 each of manuals, IT, FAQ and people. Each has an owner: Engineering, Finance, IT, Operations, People or Support.

The ones that say most about how it works:

- [Customer refunds](../../content/knowledge/policies/customer-refunds.md) and [support response times](../../content/knowledge/policies/support-response-times.md), which its own customers feel;
- [Vendor onboarding](../../content/knowledge/policies/vendor-onboarding.md) and [expense reimbursement](../../content/knowledge/policies/expense-reimbursement.md), which decide what it pays;
- [Data retention](../../content/knowledge/policies/data-retention.md), which says how long it keeps records.

It also receives [invoices, emails, letters and job postings](../../src/lib/document-model.ts), which WorkBot reads.

## What it asked for, and what we promised

Everything here has shipped. Don't add a promise that hasn't: note it in a ticket instead.

| It asked for                                       | We promised                                                                                   | Where                                                            |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| One place to send any request                      | A form, a document or a voice call files it with a team and a priority                        | [`store.ts`](../../src/lib/requests/store.ts)                    |
| Answers from its own documents                     | The chat searches the FAQ and policies, and is told to give the path of each document it used | [`system-prompt.ts`](../../src/lib/system-prompt.ts)             |
| Less typing from invoices and emails               | WorkBot reads the document. In the inbox, a person checks it first when a field is in doubt   | [`document-approval.ts`](../../src/inngest/document-approval.ts) |
| Only its own people get in                         | Only emails on its allowlist can sign in                                                      | [`auth.ts`](../../src/lib/auth.ts)                               |
| Control over what WorkBot remembers about a person | Anyone can see and delete their own memories                                                  | [`memory.ts`](../../src/lib/memory.ts)                           |
| To know what the AI costs                          | Admins see spend, errors and speed, without what people wrote                                 | [`tracing.ts`](../../src/lib/tracing.ts)                         |
