import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

import ownFile from "../../content/customers/fieldstone-supply.rules.json";
import file from "../../content/rules.json";

import {
  cleanContact,
  parseRules,
  reviewerRole,
  reviewReasons,
  rules,
  teamOf,
} from "./rules";

const [phone, company, label] = file;
const [finance, , , invoice] = ownFile;
const name = "content/rules.json";

describe("parseRules", () => {
  it("runs the product's rules, then the customer's", () => {
    expect(rules).toEqual([...file, ...ownFile]);
  });

  it("names no team or role in the product's rules", () => {
    for (const rule of file) {
      expect(rule).not.toHaveProperty("to");
      expect(rule).not.toHaveProperty("reviewer");
    }
  });

  it("refuses a customer's rule with the id of a product's", () => {
    const own = "content/customers/x.rules.json";
    expect(() =>
      parseRules([{ ...finance, id: phone.id }], own, parseRules(file, name)),
    ).toThrow(`${own} is wrong. 0.id: The rule "phone-format" is named twice.`);
  });

  it.each([
    [
      "a repeated id",
      [phone, { ...label, id: "phone-format" }],
      '1.id: The rule "phone-format" is named twice',
    ],
    [
      "a team that isn't in the customer's file",
      [{ ...finance, to: "legal" }],
      '0.to: There is no team "legal"',
    ],
    [
      "an unknown field",
      [{ ...phone, field: "fax" }],
      '0.field: Invalid input: expected "phone"',
    ],
    [
      "an unknown condition",
      [{ ...invoice, when: { under: 5000 } }],
      '0.when: Unrecognized key: "under"',
    ],
    [
      "an unknown action",
      [{ ...phone, do: "delete" }],
      "0.do: There is no such action",
    ],
    [
      "a word that could never match",
      [{ ...finance, when: { titleHas: ["Credit note"] } }],
      "0.when.titleHas.0: Use one lowercase word",
    ],
    [
      "a reviewer that isn't a role in the customer's file",
      [{ ...invoice, reviewer: "ceo" }],
      '0.reviewer: There is no role "ceo"',
    ],
    ["no list", {}, "the file: "],
  ])("refuses %s", (_, contents, problem) => {
    expect(() => parseRules(contents, name)).toThrow(
      "content/rules.json is wrong.",
    );
    expect(() => parseRules(contents, name)).toThrow(problem);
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
      changes: [{ rule: phone.id, field: "phone", before, after }],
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
        ? [{ rule: company.id, field: "company", before: null, after: name }]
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
    ["New starter needs warehouse system access", null],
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
    expect(of(5000.01)).toEqual({ total: invoice.reason });
    expect(of(5000)).toEqual({});
    expect(of(null)).toEqual({});
    expect(of(9000, "letter")).toEqual({});
  });

  it("takes the reason and the reviewer from the first rule that fits", () => {
    const { reviewer, ...anyone } = invoice;
    const two = parseRules(
      [
        { ...anyone, id: "huge", when: { over: 10_000 }, reason: "Huge." },
        invoice,
      ],
      name,
    );
    const huge = { kind: "invoice", data: { total: 12_000 } };
    const large = { kind: "invoice", data: { total: 9000 } };

    expect(reviewReasons(huge, two)).toEqual({ total: "Huge." });
    expect(reviewerRole(huge, two)).toBeUndefined();
    expect(reviewReasons(large, two)).toEqual({ total: invoice.reason });
    expect(reviewerRole(large, two)).toBe(reviewer);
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
