import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { MockLanguageModelV4 } from "ai/test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { query } from "../src/lib/db.ts";
import { asOwner } from "../src/lib/test-database.ts";
import type { Usage } from "../src/lib/models.ts";
import { printRules } from "../src/lib/rule-language.ts";
import {
  parseRules,
  productRules,
  rules,
  type Rule,
} from "../src/lib/rules.ts";
import {
  addRule,
  dryRun,
  formatDryRun,
  parseRuleArgs,
  propose,
  proposeRule,
} from "./proposal.ts";

/** A model that gives these answers in turn: an object as JSON, a text as it is, and "" as a refusal to answer. */
function answering(...answers: unknown[]) {
  let next = 0;
  return new MockLanguageModelV4({
    doGenerate: async () => {
      const answer = answers[next++];
      return {
        content:
          answer === ""
            ? []
            : [
                {
                  type: "text",
                  text:
                    typeof answer === "string"
                      ? answer
                      : JSON.stringify(answer),
                },
              ],
        finishReason: {
          unified: answer === "" ? "content-filter" : "stop",
          raw: undefined,
        },
        usage: {
          inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 5, text: 5, reasoning: 0 },
        },
        warnings: [],
      };
    },
  });
}

const wifi = `rule team-wifi
  on ticket team
  when title has "wifi"
  do set it
`;
const proposal = (text: string) => ({ text, reason: null });
const [wifiRule] = parseRules(wifi, "test");
const one = (text: string): Rule => parseRules(text, "test")[0];

/** Every message a call sent the model, instructions included. */
const sent = (model: MockLanguageModelV4, call: number) =>
  JSON.stringify(model.doGenerateCalls[call].prompt);

async function saveTickets(...titles: string[]) {
  for (const [index, title] of titles.entries()) {
    await query(
      `insert into shared_tickets (id, source, title, body, state, link, updated_at)
       values ($1, 'github', $2, 'Secret body', 'open', 'https://x.example',
         now() + $3 * interval '1 second')`,
      [`github#${index + 1}`, title, index],
    );
  }
}

beforeEach(async () => {
  await asOwner("truncate shared_tickets, contacts, requests cascade");
});

describe("parseRuleArgs", () => {
  it("reads the sentence and the flag", () => {
    expect(parseRuleArgs(["Do it"])).toEqual({
      sentence: "Do it",
      approve: false,
    });
    expect(parseRuleArgs(["--approve", "Do it"])).toEqual({
      sentence: "Do it",
      approve: true,
    });
  });

  it.each([[[]], [[" "]], [["Do", "it"]], [["Do it", "--yes"]]])(
    "refuses %j with the usage",
    (argv) => {
      expect(() => parseRuleArgs(argv)).toThrow("Usage: pnpm rule");
    },
  );
});

describe("propose", () => {
  it("gives the model the language, the fields, the customer and the rules, and no record", async () => {
    await saveTickets("A private title");
    await query(
      `insert into contacts (id, source, name, changes, original)
       values ('document#a', 'document', 'Private Person', '[]', '{}')`,
    );
    const [{ id }] = await query<{ id: string }>(
      `insert into requests (title, details, team, priority)
       values ('Pay', 'Pay it', 'finance', 'normal') returning id`,
    );
    await query(
      `insert into documents (request_id, kind, name, data, confidence, review)
       values ($1, 'invoice', 'private-invoice.pdf', '{"total": 1}', '{}', '[]')`,
      [id],
    );
    const model = answering(proposal(wifi));
    const spent: Usage[] = [];

    expect(await propose("Wifi goes to IT", model, spent)).toEqual(wifiRule);

    const prompt = sent(model, 0);
    // Only the guide's part about the language goes in, whole, and none of
    // these but the grammar is in it.
    const guide = JSON.stringify(await readFile("docs/config.md", "utf8"));
    expect(prompt).toContain("<rule>     ::=");
    expect(prompt).toContain("When a file is wrong");
    for (const other of ["Add a customer", "Add an entity", "The numbers"]) {
      expect(guide).toContain(`## ${other}`);
      expect(prompt).not.toContain(other);
    }
    for (const part of [
      "Wifi goes to IT",
      "contact: reads its phone, company and email",
      "ticket: reads its title and labels",
      "invoice: reads its total",
      "laptops, accounts, passwords",
      "The roles: [{",
      JSON.stringify(printRules(rules)).slice(1, -1),
    ]) {
      expect(guide).not.toContain(part);
      expect(prompt).toContain(part);
    }
    expect(prompt).not.toMatch(
      /private title|Secret body|Private Person|private-invoice/,
    );
    expect(model.doGenerateCalls).toHaveLength(1);
    expect(spent).toMatchObject([{ inputTokens: 10, outputTokens: 5 }]);
  });

  it.each([
    ["a typo", wifi.replace("do set", "do put"), "Line 4, column 6: expected"],
    [
      "a repeated id",
      wifi.replace("team-wifi", "team-finance"),
      "is named twice",
    ],
    ["an unknown team", wifi.replace("set it", "set legal"), "no team"],
    [
      "an unknown role",
      'rule big on invoice total when over 1 do review by ceo because "Big."',
      "no role",
    ],
    ["2 rules", wifi + wifi.replace("wifi", "lan"), "Expected one rule, not 2"],
    ["no rule", "# Nothing", "Expected one rule, not 0"],
  ])("sends %s back with the error, once", async (_, wrong, error) => {
    const model = answering(proposal(wrong), proposal(wifi));
    const spent: Usage[] = [];

    expect(await propose("Wifi goes to IT", model, spent)).toEqual(wifiRule);

    expect(sent(model, 1)).toContain(error);
    expect(spent).toHaveLength(2);
  });

  it("sends back an answer in the wrong shape", async () => {
    const model = answering("rule team-wifi", proposal(wifi));

    expect(await propose("Wifi goes to IT", model)).toEqual(wifiRule);
    expect(sent(model, 1)).toContain("The answer held no rule.");
  });

  it("sends back a rule that comes with a refusal", async () => {
    const both = { text: wifi, reason: "It can't read the text." };
    const model = answering(both, proposal(wifi));

    expect(await propose("Wifi goes to IT", model)).toEqual(wifiRule);
    expect(sent(model, 1)).toContain("a rule and a reason why no rule can");
  });

  it("asks again when the model gives no answer, and then says so", async () => {
    const spent: Usage[] = [];
    await expect(
      propose("Wifi goes to IT", answering("", ""), spent),
    ).rejects.toThrow("so nothing was added. The answer held no rule.");
    expect(spent).toHaveLength(2);
  });

  it("refuses a second wrong one, with the reason", async () => {
    const wrong = proposal(wifi.replace("set it", "set legal"));
    const model = answering(wrong, wrong, proposal(wifi));

    await expect(propose("Wifi goes to legal", model)).rejects.toThrow(
      'wrong twice, so nothing was added. The proposed rule is wrong. Line 1, column 1: There is no team "legal".',
    );
    expect(model.doGenerateCalls).toHaveLength(2);
  });

  it("refuses a sentence no rule can express, with the reason", async () => {
    const model = answering({
      text: null,
      reason: "A rule never reads a ticket's text.",
    });

    await expect(propose("Read the text", model)).rejects.toThrow(
      "No rule can do that. A rule never reads a ticket's text.",
    );
    expect(model.doGenerateCalls).toHaveLength(1);
  });
});

describe("dryRun", () => {
  it("lists the ticket a rule would change, and neither the others nor one with a team", async () => {
    await saveTickets("The wifi is down", "Wifi invoice", "A chair");

    const run = await dryRun(wifiRule);

    expect(run).toEqual({
      on: "ticket",
      count: 3,
      changes: [
        {
          record: "github#1 The wifi is down",
          field: "team",
          before: "none",
          after: "it",
        },
      ],
    });
    expect(formatDryRun(run)).toBe(
      "Tried on 3 tickets. 1 would change:\n  github#1 The wifi is down\n    team: none → it",
    );
    expect(await query("select team from shared_tickets")).toEqual([
      { team: null },
      { team: null },
      { team: null },
    ]);
  });

  it("tries the 100 latest", async () => {
    await saveTickets(
      "The wifi is down",
      ...Array.from({ length: 100 }, () => "A chair"),
    );
    expect(await dryRun(wifiRule)).toMatchObject({ count: 100, changes: [] });
  });

  it("says when nothing would change", () => {
    expect(formatDryRun({ on: "contact", count: 1, changes: [] })).toBe(
      "Tried on 1 contact. The rule would change nothing.",
    );
  });

  it("shows control characters in a record as escapes", () => {
    const text = formatDryRun({
      on: "ticket",
      count: 1,
      changes: [
        { record: "a\u001b[2J\nb", field: "team", before: "none", after: "it" },
      ],
    });
    expect(text).toContain("a\\u001b[2J\\u000ab");
  });

  it("starts a contact from the values before the current rules", async () => {
    await query(
      `insert into contacts (id, source, name, company, email, phone, changes, original)
       values
         ('document#a', 'document', 'Ana', 'Acme', 'ana@acme.example', null,
           '[{"rule": "company-from-email", "field": "company", "before": null, "after": "Acme"}]', '{}'),
         ('document#b', 'document', 'Bo', null, 'bo@gmail.com', null, '[]', '{}'),
         ('github#c', 'github', 'Cy', null, 'cy@gmail.com', null, '[]', '{}')`,
    );
    const run = await dryRun(
      one("rule any-domain on contact company do name-from-email"),
    );
    expect(run).toEqual({
      on: "contact",
      count: 2,
      changes: [
        {
          record: "document#b Bo",
          field: "company",
          before: "none",
          after: "Gmail",
        },
      ],
    });
  });

  it("says who would check an invoice, unless a current rule has it checked", async () => {
    const [{ id }] = await query<{ id: string }>(
      `insert into requests (title, details, team, priority)
       values ('Pay', 'Pay it', 'finance', 'normal') returning id`,
    );
    for (const total of [100, 2000, 6000]) {
      await query(
        `insert into documents (request_id, kind, name, data, confidence, review)
         values ($1, 'invoice', $2, $3::text::jsonb, '{}', '[]')`,
        [id, `${total}.pdf`, JSON.stringify({ total })],
      );
    }
    const rule =
      'rule big on invoice total when over 1000 do review because "Big."';
    expect(await dryRun(one(rule))).toEqual({
      on: "invoice",
      count: 3,
      changes: [
        {
          record: "2000.pdf, total 2000",
          field: "checked by",
          before: "nobody",
          after: "any admin: Big.",
        },
      ],
    });
    await query(
      `update documents set data = '{"total": "6000"}' where name = '6000.pdf'`,
    );
    await expect(dryRun(one(rule))).rejects.toThrow("expected number");
    await query("delete from documents where name = '6000.pdf'");
    const byRole = one(rule.replace("review", "review by finance-lead"));
    expect((await dryRun(byRole)).changes[0].after).toBe("finance lead: Big.");
  });
});

describe("the customer's file", () => {
  const before = "# Why\nrule a on ticket team do take-label # here\n";
  let folder: string;
  let file: string;

  beforeEach(async () => {
    folder = await mkdtemp(path.join(tmpdir(), "rules-"));
    file = path.join(folder, "x.rules");
    await writeFile(file, before);
    await saveTickets("The wifi is down", "A chair");
  });
  afterEach(() => rm(folder, { recursive: true }));

  const read = () => readFile(file, "utf8");

  /** Runs the command on the file, and gives what it printed. */
  async function run(
    model: MockLanguageModelV4,
    ask: ((question: string) => Promise<boolean>) | null,
    approve = false,
  ) {
    const lines: string[] = [];
    await proposeRule(
      { sentence: "Wifi goes to IT", approve },
      { model, ask, file, print: (text) => lines.push(text) },
    );
    return lines.join("\n");
  }

  it("gets the rule at its end after a yes, with the rest as it was", async () => {
    const ask = vi.fn(async () => {
      expect(await read()).toBe(before);
      return true;
    });

    const printed = await run(answering(proposal(wifi)), ask);

    expect(ask).toHaveBeenCalledWith(`Add this rule to ${file}?`);
    expect(await read()).toBe(`${before}\n${wifi}`);
    expect(parseRules(await read(), file, productRules)).toHaveLength(2);
    expect(printed).toContain(wifi);
    expect(printed).toContain("Tried on 2 tickets. 1 would change:");
    expect(printed).toContain(
      `Added to ${file}. The live site uses it once it's deployed.`,
    );
  });

  it("stays as it was after a no", async () => {
    const printed = await run(answering(proposal(wifi)), async () => false);

    expect(printed).toContain("Nothing was added.");
    expect(await read()).toBe(before);
  });

  it("stays as it was when nobody can answer", async () => {
    const printed = await run(answering(proposal(wifi)), null);

    expect(printed).toContain("only a person at a terminal can say yes");
    expect(await read()).toBe(before);
  });

  it("gets the rule without a question with --approve, after its dry run", async () => {
    const ask = vi.fn(async () => false);
    const printed = await run(answering(proposal(wifi)), ask, true);

    expect(ask).not.toHaveBeenCalled();
    expect(printed.indexOf("1 would change")).toBeGreaterThan(-1);
    expect(printed.indexOf("Added to")).toBeGreaterThan(
      printed.indexOf("1 would change"),
    );
    expect(await read()).toBe(`${before}\n${wifi}`);
  });

  it("stays as it was when the dry run fails, even with --approve", async () => {
    await query("update shared_tickets set labels = '[1]'");
    await expect(run(answering(proposal(wifi)), null, true)).rejects.toThrow(
      "expected string, received number",
    );
    expect(await read()).toBe(before);
  });

  it("stays as it was after 2 wrong rules, even with --approve", async () => {
    const wrong = proposal("rule a");
    await expect(run(answering(wrong, wrong), null, true)).rejects.toThrow(
      "wrong twice",
    );
    expect(await read()).toBe(before);
  });

  it.each([
    ["an empty file", "", wifi],
    ["a file with no last line break", "# End", `# End\n\n${wifi}`],
  ])("takes %s", async (_, text, after) => {
    await writeFile(file, text);
    await addRule(wifiRule, file, text);
    expect(await read()).toBe(after);
  });

  it("isn't saved when the new file would be wrong", async () => {
    await writeFile(file, wifi);
    await expect(addRule(wifiRule, file, wifi)).rejects.toThrow(
      "is named twice",
    );
    expect(await read()).toBe(wifi);
  });

  it("isn't changed by a yes when someone edited it after the dry run", async () => {
    const edited = `${before}# Edited while the question waited\n`;
    const ask = async () => {
      await writeFile(file, edited);
      return true;
    };
    await expect(run(answering(proposal(wifi)), ask)).rejects.toThrow(
      "changed after the dry run",
    );
    expect(await read()).toBe(edited);
  });
});
