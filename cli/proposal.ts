// How `pnpm rule` turns a sentence into a rule: a model proposes it, a dry run
// tries it on saved records, and a yes adds it to the customer's file. Plain
// functions, so tests run them with a scripted model.

import { readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";

import {
  generateText,
  NoObjectGeneratedError,
  NoOutputGeneratedError,
  Output,
  type LanguageModel,
  type ModelMessage,
} from "ai";
import { z } from "zod";

import { config } from "../src/lib/config.ts";
import { customer } from "../src/lib/customer.ts";
import { query } from "../src/lib/db.ts";
import { usageOf, type Usage } from "../src/lib/models.ts";
import { printRules } from "../src/lib/rule-language.ts";
import {
  Change,
  cleanContact,
  parseRules,
  productRules,
  reviewerRole,
  reviewReasons,
  rules,
  teamOf,
  type Rule,
} from "../src/lib/rules.ts";
import { withTrace } from "../src/lib/tracing.ts";
import { printable } from "./commands.ts";

const usage = 'Usage: pnpm rule "<what the rule should do>" [--approve]';

/** Reads the sentence and the flag, or throws a message that ends with the usage line. */
export function parseRuleArgs(argv: string[]): {
  sentence: string;
  approve: boolean;
} {
  try {
    const { values, positionals } = parseArgs({
      args: argv,
      options: { approve: { type: "boolean", default: false } },
      allowPositionals: true,
    });
    const [sentence, ...rest] = positionals;
    if (!sentence?.trim() || rest.length > 0) {
      throw new Error("Say what the rule should do, in one pair of quotes.");
    }
    return { sentence, approve: values.approve };
  } catch (error) {
    throw new Error(`${(error as Error).message}\n${usage}`);
  }
}

const Answer = z.object({
  text: z
    .string()
    .nullable()
    .describe(
      "The rule's whole text in the language, from the word `rule` to the end of its action, without comments. Null when no rule can do what the sentence asks.",
    ),
  reason: z
    .string()
    .nullable()
    .describe(
      "When text is null, why no rule can do it, in one plain sentence for the person who asked. Otherwise null.",
    ),
});

const guide = "docs/config.md";
const heading = "\n## The language of the rules\n";

/** The guide's part about the rules' language, without how to add a customer or an entity. */
async function language(): Promise<string> {
  const part = (await readFile(guide, "utf8")).split(heading)[1];
  if (!part)
    throw new Error(`${guide} has no part called "The language of the rules".`);
  return part.split("\n## ")[0].trim();
}

/** What the model is told: the language, what a rule can read, and the customer. Never a record. */
async function instructions(): Promise<string> {
  const { company, teams, roles } = customer;
  return [
    `You write one rule for ${company.name}, ${company.description}, from a sentence that says what it should do. The rule is in the language described below.`,
    `What a rule can read and change:
- contact: reads its phone, company and email. Changes its phone's format, or fills in a missing company.
- ticket: reads its title and labels, never its text, its author or its date. Gives a team to a ticket without one.
- invoice: reads its total, never its currency, vendor or lines. Has a person check it.`,
    `The rules run in order, and yours runs after the current ones. The first team or review rule that fits a record wins. A title matches on whole words, so list a word's singular and plural. Use only the words the sentence gives and their other forms.`,
    `Do exactly what the sentence asks. When the language can't express all of it, answer with no rule and the reason, rather than a rule that does something else. Give the rule an id no current rule has, such as team-finance for one that gives tickets to finance.`,
    `The teams, with what each one takes: ${JSON.stringify(teams.map(({ id, label, files }) => ({ id, label, files })))}`,
    `The roles: ${JSON.stringify(roles)}`,
    `The current rules:\n\n${printRules(rules)}`,
    `The language:\n\n${await language()}`,
  ].join("\n\n");
}

/** The one rule in a proposal's text, checked as a rule that joins the current ones. */
function checkProposal(text: string): Rule {
  const proposed = parseRules(text, "The proposed rule", rules);
  if (proposed.length !== 1) {
    throw new Error(`Expected one rule, not ${proposed.length}.`);
  }
  return proposed[0];
}

/**
 * The rule a model writes for a sentence. A wrong one goes back once, with the
 * error. Throws when the second is wrong too, or when no rule can do it. Each
 * call joins `spent` as it's answered.
 */
export async function propose(
  sentence: string,
  model: LanguageModel,
  spent: Usage[] = [],
): Promise<Rule> {
  const system = await instructions();
  const messages: ModelMessage[] = [{ role: "user", content: sentence }];
  for (let attempt = 1; ; attempt++) {
    let answer: z.infer<typeof Answer> | undefined;
    let said: string | undefined;
    let problem: string;
    try {
      const result = await withTrace(
        { name: "propose-rule", prompt: "workbot/propose-rule@2" },
        () =>
          generateText({
            model,
            instructions: system,
            messages,
            output: Output.object({ schema: Answer }),
            maxOutputTokens: 2_048,
            abortSignal: AbortSignal.timeout(60_000),
          }),
      );
      spent.push(usageOf(result, model));
      answer = result.output;
      said = JSON.stringify(answer);
    } catch (error) {
      if (NoObjectGeneratedError.isInstance(error)) {
        spent.push(usageOf(error, model));
        said = error.text;
        // A refusal or an empty answer throws the other one, once it's in `spent`.
      } else if (!NoOutputGeneratedError.isInstance(error)) throw error;
    }
    if (answer?.text === null && answer.reason) {
      throw new Error(`No rule can do that. ${answer.reason}`);
    }
    try {
      if (!answer?.text) throw new Error("The answer held no rule.");
      if (answer.reason) {
        throw new Error(
          `The answer held a rule and a reason why no rule can do it: ${answer.reason}`,
        );
      }
      return checkProposal(answer.text);
    } catch (error) {
      problem = (error as Error).message;
    }
    if (attempt === 2) {
      throw new Error(
        `The model's rule was wrong twice, so nothing was added. ${problem}`,
      );
    }
    if (said) messages.push({ role: "assistant", content: said });
    messages.push({ role: "user", content: `${problem} Answer again.` });
  }
}

/** How many of the latest records a dry run tries. */
const tried = 100;

type DryRun = {
  /** What was tried, such as "ticket". */
  on: Rule["on"];
  count: number;
  changes: { record: string; field: string; before: string; after: string }[];
};

/** What a rule would change in the latest saved records of its kind, run after the current ones. Saves nothing. */
export async function dryRun(rule: Rule): Promise<DryRun> {
  const withRule = [...rules, rule];
  const of = <T>(rows: T[], change: (row: T) => DryRun["changes"][number]) => ({
    on: rule.on,
    count: rows.length,
    changes: rows.map(change).filter(({ before, after }) => before !== after),
  });
  switch (rule.on) {
    case "ticket": {
      const rows = z
        .array(
          z.object({
            id: z.string(),
            title: z.string(),
            labels: z.array(z.string()),
          }),
        )
        .parse(
          await query(
            `select id, title, labels from shared_tickets
             where source = 'github'
             order by updated_at desc, id desc limit $1`,
            [tried],
          ),
        );
      return of(rows, (ticket) => ({
        record: `${ticket.id} ${ticket.title}`,
        field: rule.field,
        before: teamOf(ticket).team ?? "none",
        after: teamOf(ticket, withRule).team ?? "none",
      }));
    }
    case "contact": {
      const rows = z
        .array(
          z.object({
            id: z.string(),
            name: z.string().nullable(),
            company: z.string().nullable(),
            email: z.string().nullable(),
            phone: z.string().nullable(),
            changes: z.array(Change),
          }),
        )
        .parse(
          await query(
            // A contact has no date, and outlives the document that gave it.
            `select c.id, c.name, c.company, c.email, c.phone, c.changes
             from contacts c
             left join documents d on d.id::text = c.original->>'document'
             where c.source = 'document'
             order by d.created_at desc nulls last, d.seq desc, c.id limit $1`,
            [tried],
          ),
        );
      return of(rows, (contact) => ({
        record: [contact.id, contact.name].filter(Boolean).join(" "),
        field: rule.field,
        before: cleanContact(contact, contact.changes)[rule.field] ?? "none",
        after:
          cleanContact(contact, contact.changes, withRule)[rule.field] ??
          "none",
      }));
    }
    case "invoice": {
      const rows = z
        .array(
          z.object({
            name: z.string(),
            kind: z.string(),
            data: z.looseObject({ total: z.number().nullable() }),
          }),
        )
        .parse(
          await query(
            `select name, kind, data from documents where kind = 'invoice'
             order by created_at desc, seq desc limit $1`,
            [tried],
          ),
        );
      const check = (invoice: (typeof rows)[number], from: Rule[]) => {
        const reason = reviewReasons(invoice, from)[rule.field];
        if (!reason) return "nobody";
        const id = reviewerRole(invoice, from);
        const role = customer.roles.find((role) => role.id === id);
        return `${role?.name ?? "any admin"}: ${reason}`;
      };
      return of(rows, (invoice) => ({
        record: `${invoice.name}, total ${invoice.data.total ?? "none"}`,
        field: "checked by",
        before: check(invoice, rules),
        after: check(invoice, withRule),
      }));
    }
  }
}

/** A dry run for a person: how many records it tried, and each that would change. */
export function formatDryRun({ on, count, changes }: DryRun): string {
  const found =
    changes.length === 0
      ? "The rule would change nothing."
      : `${changes.length} would change:`;
  // The records' words come from anyone, so a control character shows as an escape.
  const lines = changes.flatMap(({ record, field, before, after }) => [
    `  ${printable(record)}`,
    `    ${printable(`${field}: ${before} → ${after}`)}`,
  ]);
  return [
    `Tried on ${count} ${count === 1 ? on : `${on}s`}. ${found}`,
    ...lines,
  ].join("\n");
}

/** The rules of the customer in CUSTOMER, by its name in the repository. */
const customerFile = `content/customers/${config.customer}.rules`;

/** Adds a rule at the end of a customer's file, once the whole new file is checked. `text` is the file as it was for the dry run: if it has changed since, the rule could do something else, so nothing is added. */
export async function addRule(
  rule: Rule,
  file: string,
  text: string,
): Promise<void> {
  if ((await readFile(file, "utf8")) !== text) {
    throw new Error(
      `Nothing was added: ${file} changed after the dry run. Run it again.`,
    );
  }
  const gap = text === "" ? "" : text.endsWith("\n") ? "\n" : "\n\n";
  const added = `${text}${gap}${printRules([rule])}`;
  parseRules(added, file, productRules);
  await writeFile(file, added);
}

/** Proposes a rule, shows its dry run, and adds it after a yes. `ask` is null when nobody is there to answer. */
export async function proposeRule(
  { sentence, approve }: { sentence: string; approve: boolean },
  {
    model,
    ask,
    spent = [],
    file = customerFile,
    print = console.log,
  }: {
    model: LanguageModel;
    ask: ((question: string) => Promise<boolean>) | null;
    spent?: Usage[];
    file?: string;
    print?: (text: string) => void;
  },
): Promise<void> {
  const text = await readFile(file, "utf8");
  const rule = await propose(sentence, model, spent);
  print(printable(`\n${printRules([rule])}`, { keepLines: true }));
  print(`${formatDryRun(await dryRun(rule))}\n`);
  if (!approve && !ask) {
    print("Nothing was added: only a person at a terminal can say yes.");
    return;
  }
  if (!approve && !(await ask?.(`Add this rule to ${file}?`))) {
    print("Nothing was added.");
    return;
  }
  await addRule(rule, file, text);
  print(`Added to ${file}. The live site uses it once it's deployed.`);
}
