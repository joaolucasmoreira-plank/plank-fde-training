// The kinds of document WorkBot turns into typed records. A model fills
// these schemas, so every field and every choice says in words what it
// means and when it applies; those descriptions are the only place the
// rules live. A value the document doesn't give is null, never left out, so
// every field stays required, and a list the
// document doesn't fill is empty. cli/ imports it, so it imports packages and
// relative paths only.

import { z } from "zod";

import { priorities } from "./requests/options.ts";

/**
 * A date as YYYY-MM-DD. A schema can't read "October 1, 2026", but the
 * model can, so it's asked to write every date this way.
 */
const date = z.iso
  .date()
  .nullable()
  .describe(
    "Write it as YYYY-MM-DD, whatever format the document uses; null when the document doesn't give it.",
  );

/** An ISO 4217 code, such as USD, EUR or BRL. */
const currency = z
  .string()
  .regex(/^[A-Z]{3}$/)
  .nullable()
  .describe(
    "The ISO 4217 code of the currency, such as USD, EUR or BRL, from its symbol or name; null when the document doesn't say.",
  );

/** A text the document may not give. */
const text = (description: string) =>
  z
    .string()
    .nullable()
    .describe(`${description} Null when the document doesn't give it.`);

/** An amount of money the document may not give. */
const money = (description: string) =>
  z
    .number()
    .nullable()
    .describe(
      `${description} As a plain number, such as 1250.5, without symbols or thousands separators; null when the document doesn't give it.`,
    );

/** How to reach whoever sent the document, for its contact. */
const contactFields = (who: string) => ({
  email: text(`${who}'s email address, on its own.`),
  phone: text(`${who}'s phone number, as written.`),
});

export const Invoice = z
  .object({
    vendor: text("The business that issued the invoice and is owed the money."),
    ...contactFields("The vendor"),
    number: text("The invoice's own number or reference, as printed."),
    issueDate: date.describe(
      "The date the invoice was issued, as YYYY-MM-DD; null when it doesn't give one.",
    ),
    dueDate: date.describe(
      "The date payment is due, as YYYY-MM-DD; work it out from the terms only when they give a number of days from the issue date. Null when neither gives it.",
    ),
    currency,
    lines: z
      .array(
        z.object({
          description: text("What was sold or done."),
          quantity: z
            .number()
            .nullable()
            .describe("How many, or null when the line doesn't say."),
          unitPrice: money("The price of one."),
          amount: money("The line's total."),
        }),
      )
      .describe(
        "One entry per line item, in the invoice's order; empty when it lists none.",
      ),
    subtotal: money("The total before tax."),
    tax: money("The tax charged, in money, not as a rate."),
    total: money("The amount to pay, tax included."),
    terms: text('The payment terms as written, such as "Net 30".'),
  })
  .describe(
    "An invoice: a bill a vendor sends for goods or work, or a receipt for one already paid.",
  );

/** What an email wants, defined so two can't both apply. */
export const intents = [
  "complaint",
  "request",
  "question",
  "information",
] as const;

export const Email = z
  .object({
    from: text("Who sent the email: a name, an address, or both."),
    ...contactFields("The sender"),
    to: z
      .array(z.string())
      .describe(
        "Who it's addressed to, one entry each; empty when it doesn't say.",
      ),
    subject: text("The subject line."),
    intent: z
      .enum(intents)
      .describe(
        "What the email is for. complaint: something went wrong, such as goods arriving damaged, late, wrong or missing, a service that failed, or a charge that's too high; it is a complaint even if it asks for a fix, a refund or a replacement. request: it asks for something new and nothing went wrong, such as an order, access or a change. question: it only asks for information and wants nothing done. information: it asks for nothing and only tells, such as an update or a notice.",
      ),
    actions: z
      .array(z.string())
      .describe(
        'Each thing the sender asks the reader to do, as a short imperative, such as "Send replacements for the 3 broken chairs"; empty when it asks for nothing.',
      ),
    urgency: z
      .enum(priorities)
      .describe(
        "How soon it needs handling. urgent: work or money is stopped now, or a deadline is today. high: something went wrong that blocks the sender, or a deadline within a few days. normal: it needs handling but nothing is blocked. low: no action needed, or whenever is fine.",
      ),
  })
  .describe(
    "An email: a message with From and To lines or a subject, whatever it asks for, even a payment reminder or a request for leave.",
  );

export const Letter = z
  .object({
    from: text("Who wrote the letter or filled in the form."),
    ...contactFields("The writer"),
    to: text("Who it's addressed to."),
    date: date.describe(
      "The date written on it, as YYYY-MM-DD; null when it has none.",
    ),
    subject: text(
      "What it's about, in its own words when it gives a subject line.",
    ),
    summary: z
      .string()
      .describe("What it says, in one or two plain sentences."),
    fields: z
      .array(
        z.object({
          label: z.string().describe("The field's label, as printed."),
          value: z
            .string()
            .nullable()
            .describe(
              "What was filled in, as written; null when it was left blank.",
            ),
        }),
      )
      .describe(
        "For a filled form, each field and what was filled in, in the form's order; empty for a letter with no form.",
      ),
    requested: z
      .array(z.string())
      .describe(
        "Each thing it asks the reader to do, as a short imperative; empty when it asks for nothing.",
      ),
  })
  .describe(
    "A letter on paper, or a filled-in form such as an application or a registration.",
  );

export const workplaces = ["onsite", "hybrid", "remote"] as const;

export const salaryPeriods = ["hour", "day", "week", "month", "year"] as const;

export const JobPosting = z
  .object({
    title: text("The job's title."),
    company: text("The company hiring."),
    location: text('Where the job is, as written, such as "Lisbon, Portugal".'),
    salary: z
      .object({
        min: money(
          "The lowest pay in the range, or the only figure when it gives one.",
        ),
        max: money(
          "The highest pay in the range, or the only figure when it gives one.",
        ),
        currency,
        period: z
          .enum(salaryPeriods)
          .nullable()
          .describe(
            "What the figures pay for: hour, day, week, month or year; null when the posting doesn't say.",
          ),
      })
      .nullable()
      .describe("The pay the posting offers; null when it gives no figure."),
    requirements: z
      .array(z.string())
      .describe(
        "Each skill, experience or qualification it asks for; empty when it lists none.",
      ),
    responsibilities: z
      .array(z.string())
      .describe("Each thing the job involves doing; empty when it lists none."),
    workplace: z
      .enum(workplaces)
      .nullable()
      .describe(
        "Where the work is done. onsite: at the employer's place every working day. hybrid: some days there and some at home. remote: from anywhere, never required to come in. Null when the posting doesn't say.",
      ),
  })
  .describe("A job posting: an advert for an open position.");

/** Every kind of document, by the name `pnpm extract --as` takes. */
export const schemas = {
  invoice: Invoice,
  email: Email,
  letter: Letter,
  job: JobPosting,
} as const;

export type Kind = keyof typeof schemas;

export const kinds = Object.keys(schemas) as Kind[];

// A missing email or phone reads as null: records saved before Day 28 have neither.
const stored = {
  email: z.string().nullable().default(null),
  phone: z.string().nullable().default(null),
};

/** A record WorkBot read, with its kind, so the kind always names its schema. */
export const DocumentRecord = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("invoice"), data: Invoice.extend(stored) }),
  z.object({ kind: z.literal("email"), data: Email.extend(stored) }),
  z.object({ kind: z.literal("letter"), data: Letter.extend(stored) }),
  z.object({ kind: z.literal("job"), data: JobPosting }),
]);
export type DocumentRecord = z.infer<typeof DocumentRecord>;

export type Invoice = z.infer<typeof Invoice>;
export type Email = z.infer<typeof Email>;
export type Letter = z.infer<typeof Letter>;
export type JobPosting = z.infer<typeof JobPosting>;
