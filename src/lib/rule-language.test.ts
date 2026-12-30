import { readdirSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { keywords, printRules, readRules } from "./rule-language";
import { parseRules, type Rule } from "./rules";

const read = (text: string) =>
  readRules(text, "x.rules").map(({ rule }) => rule);

const label = "rule a on ticket team do take-label";
const labelRule = { id: "a", on: "ticket", field: "team", do: "take-label" };

/** A review rule's reason, for a text between quotes. */
const reasonOf = (text: string) => {
  const [rule] = read(
    `rule a on invoice total when over 1 do review because "${text}"`,
  );
  return (rule as Rule & { reason: string }).reason;
};

describe("readRules", () => {
  it.each([
    [
      "format-phone",
      "rule a on contact phone do format-phone",
      { id: "a", on: "contact", field: "phone", do: "format-phone" },
    ],
    [
      "name-from-email",
      "rule a on contact company do name-from-email",
      {
        id: "a",
        on: "contact",
        field: "company",
        do: "name-from-email",
        except: [],
      },
    ],
    [
      "name-from-email with exceptions",
      'rule a on contact company do name-from-email except "a.com", "b.com"',
      {
        id: "a",
        on: "contact",
        field: "company",
        do: "name-from-email",
        except: ["a.com", "b.com"],
      },
    ],
    ["take-label", label, labelRule],
    [
      "set",
      'rule a on ticket team when title has "x", "é" do set it',
      {
        id: "a",
        on: "ticket",
        field: "team",
        when: { titleHas: ["x", "é"] },
        do: "set",
        to: "it",
      },
    ],
    [
      "review",
      'rule a on invoice total when over 5000 do review because "Big."',
      {
        id: "a",
        on: "invoice",
        field: "total",
        when: { over: 5000 },
        do: "review",
        reason: "Big.",
      },
    ],
    [
      "review by a role, over a decimal",
      'rule a on invoice total when over 99.5 do review by finance-lead because "Big."',
      {
        id: "a",
        on: "invoice",
        field: "total",
        when: { over: 99.5 },
        do: "review",
        reviewer: "finance-lead",
        reason: "Big.",
      },
    ],
  ])("reads %s", (_, text, rule) => {
    expect(read(text)).toEqual([rule]);
  });

  it.each(["", "\n\n", "# Nothing yet", "# One\n  # Two\n"])(
    "reads no rules in %j",
    (text) => {
      expect(read(text)).toEqual([]);
    },
  );

  it("skips comments and blank lines, and takes any line break or indent", () => {
    const text = `# First\r\n\r\nrule a # its id\r\n\ton ticket team\n\n do take-label# "end"`;
    expect(read(text)).toEqual([labelRule]);
  });

  it("keeps a # inside quotes", () => {
    expect(reasonOf("Over #1")).toBe("Over #1");
  });

  it("says where each rule starts", () => {
    const places = readRules(`${label}\n# b\n\n  ${label}`, "x.rules").map(
      ({ place }) => place,
    );
    expect(places).toEqual(["Line 1, column 1", "Line 4, column 3"]);
  });

  it.each([
    [String.raw`Say \"no\"`, 'Say "no"'],
    [String.raw`a\\b`, String.raw`a\b`],
    [String.raw`\d`, String.raw`\d`],
    [String.raw`\\d`, String.raw`\d`],
    [String.raw`\n`, String.raw`\n`],
    [String.raw`\\\"`, String.raw`\"`],
  ])("reads the text %s as %s", (written, text) => {
    expect(reasonOf(written)).toBe(text);
  });

  it.each(keywords)("refuses the keyword %s as a name", (word) => {
    expect(() => read(`rule ${word} on ticket team do take-label`)).toThrow(
      "x.rules is wrong. Line 1, column 6: expected a name.",
    );
  });

  it.each(["team-from-label", "do-it", "contacts", "on-review", "format"])(
    "takes %s as a name",
    (id) => {
      expect(read(`rule ${id} on ticket team do take-label`)).toEqual([
        { ...labelRule, id },
      ]);
    },
  );

  it.each([
    ["rle a", 1, 1, "rule"],
    ["rule a\n  on contact fax", 2, 14, '"company" or "phone"'],
    ["rule a\n  on ticket phone", 2, 13, '"team"'],
    [
      "rule a\n  on ticket team\n  do take-labels",
      3,
      16,
      "the end of the word",
    ],
    ["rule a on ticket team do", 1, 25, '"take-label"'],
    ["rule a on ticket team when title has x", 1, 38, "a quoted text"],
    [
      'rule a on ticket team when title has "x\n" do set it',
      1,
      38,
      "a quoted text",
    ],
    [
      'rule a on ticket team when title has "x", do set it',
      1,
      43,
      "a quoted text",
    ],
    ['rule a on ticket team when title has "x" do set team', 1, 49, "a name"],
    ["rule a on invoice total when over 5,000 do review", 1, 36, '"do"'],
    ["rule a on invoice total when over -1 do review", 1, 35, "a number"],
    ["rule a on invoice total when over 1.005 do review", 1, 39, '"do"'],
    ["rule A on ticket team do take-label", 1, 6, "a name"],
    ["ruler a on ticket team do take-label", 1, 5, "the end of the word"],
  ])("refuses %j at line %i, column %i", (text, line, column, expected) => {
    expect(() => read(text)).toThrow(
      `x.rules is wrong. Line ${line}, column ${column}: expected `,
    );
    expect(() => read(text)).toThrow(expected);
  });
});

describe("printRules", () => {
  const files = [
    "content/rules.rules",
    ...readdirSync("content/customers")
      .filter((file) => file.endsWith(".rules"))
      .map((file) => `content/customers/${file}`),
  ];

  it.each(files)("prints %s as text that reads back the same", (file) => {
    const rules = read(readFileSync(file, "utf8")) as Rule[];
    expect(read(printRules(rules))).toEqual(rules);
  });

  it("drops comments, and keeps a # inside quotes", () => {
    const text = `# Why
rule a # its id
  on invoice total
  when over 1
  do review because "Check invoice #1"
`;
    expect(printRules(parseRules(text, "x.rules"))).toBe(
      text.replace("# Why\n", "").replace(" # its id", ""),
    );
  });

  it("prints a rule a part to a line, with a blank line between rules", () => {
    const text = `rule a
  on ticket team
  when title has "x", "y"
  do set it

rule b
  on invoice total
  when over 5000
  do review by finance-lead because "Big."
`;
    expect(printRules(parseRules(text, "x.rules"))).toBe(text);
  });

  it.each([0, 0.1, 5000.25, 1e21])("keeps a limit of %d", (over) => {
    const rule: Rule = {
      id: "a",
      on: "invoice",
      field: "total",
      when: { over },
      do: "review",
      reason: String.raw`Say \"no\" to \d and \\ `,
    };
    expect(read(printRules([rule]))).toEqual([rule]);
  });

  it("prints no rules as an empty text", () => {
    expect(printRules([])).toBe("");
  });
});

describe("docs/config.md", () => {
  const doc = readFileSync("docs/config.md", "utf8");
  const blocks = (language: string) =>
    [
      ...doc.matchAll(new RegExp(`^\`\`\`${language}\\n(.*?)^\`\`\``, "gms")),
    ].map(([, text]) => text);

  it("has the parser's keywords in its grammar", () => {
    const words = blocks("bnf")[0].matchAll(/"([a-z][a-z-]+)"/g);
    expect(new Set([...words].map(([, word]) => word))).toEqual(
      new Set(keywords),
    );
  });

  it("has an example of each kind of rule, which the parser reads", () => {
    const rules = blocks("rules").flatMap((text) =>
      parseRules(text, "docs/config.md"),
    );
    expect(new Set(rules.map((rule) => rule.do))).toEqual(
      new Set([
        "format-phone",
        "name-from-email",
        "take-label",
        "set",
        "review",
      ]),
    );
  });
});
