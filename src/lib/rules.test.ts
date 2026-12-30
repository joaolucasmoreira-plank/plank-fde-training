import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

import {
  cleanContact,
  parseRules,
  reviewerRole,
  reviewReasons,
  rules,
  teamOf,
} from "./rules";

const name = "content/rules.rules";
const reason = "Over 5,000, so the finance lead should check it.";

describe("parseRules", () => {
  it("runs the product's rules, then the customer's", () => {
    expect(rules.map(({ id }) => id)).toEqual([
      "phone-format",
      "company-from-email",
      "team-from-label",
      "team-finance",
      "team-support",
      "team-operations",
      "large-invoice",
      "team-it",
    ]);
  });

  it("names no team or role in the product's rules", async () => {
    for (const rule of parseRules(await readFile(name, "utf8"), name)) {
      expect(rule).not.toHaveProperty("to");
      expect(rule).not.toHaveProperty("reviewer");
    }
  });

  it("refuses a customer's rule with the id of a product's", () => {
    const own = "content/customers/x.rules";
    const label = "rule team-from-label on ticket team do take-label";
    expect(() => parseRules(label, own, parseRules(label, name))).toThrow(
      `${own} is wrong. Line 1, column 1: The rule "team-from-label" is named twice.`,
    );
  });

  it.each([
    [
      "a repeated id",
      "rule a on contact phone do format-phone\n\n  rule a on ticket team do take-label",
      'Line 3, column 3: The rule "a" is named twice',
    ],
    [
      "a team that isn't in the customer's file",
      '# Legal\nrule a\n  on ticket team\n  when title has "contract"\n  do set legal',
      'Line 2, column 1: There is no team "legal"',
    ],
    [
      "a reviewer that isn't a role in the customer's file",
      'rule a on invoice total when over 1 do review by ceo because "Big."',
      'Line 1, column 1: There is no role "ceo"',
    ],
    [
      "a word that could never match",
      'rule a on ticket team when title has "Credit note" do set finance',
      'Line 1, column 1: "Credit note" isn\'t one lowercase word',
    ],
    [
      "a domain that isn't one",
      'rule a on contact company do name-from-email except "Gmail.com"',
      'Line 1, column 1: "Gmail.com" isn\'t a domain in lowercase',
    ],
    [
      "an empty reason",
      'rule a on invoice total when over 1 do review because " "',
      "Line 1, column 1: The reason is empty",
    ],
    [
      "a typo",
      "rule a\n  on contact phone\n  do format-fone",
      'Line 3, column 6: expected "format-phone"',
    ],
  ])("refuses %s", (_, text, problem) => {
    expect(() => parseRules(text, name)).toThrow(
      `${name} is wrong. ${problem}.`,
    );
  });

  it("names a repeated id even when the first rule with it is wrong", () => {
    const text = `rule a on ticket team when title has "x" do set legal
      rule a on ticket team do take-label`;
    expect(() => parseRules(text, name)).toThrow(
      'Line 1, column 1: There is no team "legal"; Line 2, column 7: The rule "a" is named twice.',
    );
  });

  it("names every wrong value at once", () => {
    const set = (id: string, team: string) =>
      `rule ${id} on ticket team when title has "x" do set ${team}\n`;
    expect(() =>
      parseRules(set("a", "legal") + set("b", "sales"), name),
    ).toThrow(
      'Line 1, column 1: There is no team "legal"; Line 2, column 1: There is no team "sales".',
    );
  });
});

describe("cleanContact", () => {
  const nobody = { company: null, email: null, phone: null };

  it.each([
    ["+1 209 555 0147", "+12095550147"],
    ["(209) 555-0147", "+12095550147"],
    ["209.555.0147", "+12095550147"],
    ["2095550147", "+12095550147"],
    ["+351 278 555 0143", "+3512785550143"],
    ["+44 20 7946 0958", "+442079460958"],
  ])("writes %s as %s, and says so", (before, after) => {
    expect(cleanContact({ ...nobody, phone: before })).toEqual({
      company: null,
      phone: after,
      changes: [{ rule: "phone-format", field: "phone", before, after }],
    });
  });

  it.each([
    "555 0142",
    "+1 555 0142",
    "41 5550-0147",
    "(19) 5555-0142",
    "600 555 014",
    "209 5550147",
    "+44 (0)20 7946 0958",
    "+39 (0)6 1234 5678",
    "209555 0147",
    "209) 555 0147",
    "+351 278 555 014/015",
    "+12095550147",
  ])("leaves %s as written", (phone) => {
    expect(cleanContact({ ...nobody, phone })).toEqual({
      company: null,
      phone,
      changes: [],
    });
  });

  it.each([
    ["ana@brightline-retail.example", "Brightline Retail"],
    ["ana@acme.example", "Acme"],
    ["ana@gmail.com", null],
    ["ana@hotmail.fr", null],
    ["ana@acme.co.uk", null],
    ["ana@xn--blbr-roah.example", null],
    ["ana@blåbær.example", null],
  ])("names the company of %s: %s", (email, name) => {
    const clean = cleanContact({ ...nobody, email });
    expect(clean.company).toBe(name);
    expect(clean.changes).toEqual(
      name
        ? [
            {
              rule: "company-from-email",
              field: "company",
              before: null,
              after: name,
            },
          ]
        : [],
    );
  });

  it("keeps the company a document gave", () => {
    expect(
      cleanContact({ ...nobody, company: "Bright", email: "a@acme.example" }),
    ).toMatchObject({ company: "Bright", changes: [] });
  });

  it("starts again from the values before its earlier changes", () => {
    const contact = {
      company: null,
      email: "a@acme.example",
      phone: "209 555 0147",
    };
    const once = cleanContact(contact);

    expect(cleanContact({ ...contact, ...once }, once.changes)).toEqual(once);
  });
});

describe("teamOf", () => {
  const team = (title: string, labels: string[] = []) =>
    teamOf({ title, labels }).team;

  it.each([
    ["Supplier INVOICE charged twice", "finance"],
    ["Customer can't use the label printer", "support"],
    ["Label printer jams", "operations"],
    ["Invoice-12 is late", "finance"],
    ["Invoicing is slow", null],
    ["New starter needs warehouse system access", "it"],
    ["Customer can't open their account", "support"],
    ["The meeting room is cold", null],
  ])(
    "sends %j to %s, by the first rule with a whole word of it",
    (title, to) => {
      expect(team(title)).toBe(to);
    },
  );

  it("takes a label that is a team's name before the title", () => {
    expect(team("Label printer jams", ["urgent", "IT"])).toBe("it");
    expect(team("Label printer jams", ["finance-2027"])).toBe("operations");
  });

  it("records the rule and the team", () => {
    expect(teamOf({ title: "Refund", labels: [] }).changes).toEqual([
      { rule: "team-finance", field: "team", before: null, after: "finance" },
    ]);
  });
});

describe("reviewReasons", () => {
  const of = (total: number | null, kind = "invoice") =>
    reviewReasons({ kind, data: { total, currency: "BRL" } });

  it("flags an invoice over 5,000, in any currency, with the reason", () => {
    expect(of(5000.01)).toEqual({ total: reason });
    expect(of(5000)).toEqual({});
    expect(of(null)).toEqual({});
    expect(of(9000, "letter")).toEqual({});
  });

  it("takes the reason and the reviewer from the first rule that fits", () => {
    const two = parseRules(
      `rule huge on invoice total when over 10000 do review because "Huge."
       rule large on invoice total when over 5000 do review by finance-lead because "${reason}"`,
      name,
    );
    const huge = { kind: "invoice", data: { total: 12_000 } };
    const large = { kind: "invoice", data: { total: 9000 } };

    expect(reviewReasons(huge, two)).toEqual({ total: "Huge." });
    expect(reviewerRole(huge, two)).toBeUndefined();
    expect(reviewReasons(large, two)).toEqual({ total: reason });
    expect(reviewerRole(large, two)).toBe("finance-lead");
  });
});

describe("docs/data-layer.md", () => {
  it("has a row for each rule, in the order they run", async () => {
    const doc = await readFile("docs/data-layer.md", "utf8");
    const section = doc.split("\n## The rules\n")[1].split("\n## ")[0];
    const rows = [...section.matchAll(/^\| `([\w-]+)`/gm)].map(([, id]) => id);

    expect(rows).toEqual(rules.map(({ id }) => id));
  });
});
