// The language of the rules files, content/rules.rules and the customers'. It
// turns text into rules and back. docs/config.md has the grammar in BNF, and
// changes with this one. It knows the shape of a rule, not which teams, roles
// or domains are right: src/lib/rules.ts checks those.

import * as ohm from "ohm-js";

import type { Rule } from "./rules.ts";

// Ohm skips spaces, line breaks and comments between the parts of a rule whose
// name starts with a capital, and nowhere else. kw<"x"> is x as a whole word.
const productions = String.raw`
  File = Rule*

  Rule = kw<"rule"> name kw<"on"> Body

  Body
    = kw<"contact"> kw<"phone"> kw<"do"> kw<"format-phone"> -- formatPhone
    | kw<"contact"> kw<"company"> kw<"do"> kw<"name-from-email"> Except? -- nameFromEmail
    | kw<"ticket"> kw<"team"> kw<"do"> kw<"take-label"> -- takeLabel
    | kw<"ticket"> kw<"team"> kw<"when"> kw<"title"> kw<"has"> Texts kw<"do"> kw<"set"> name -- set
    | kw<"invoice"> kw<"total"> kw<"when"> kw<"over"> number kw<"do"> kw<"review"> By? kw<"because"> text -- review

  Except = kw<"except"> Texts
  By = kw<"by"> name
  Texts = NonemptyListOf<text, ",">

  name (a name) = ~keyword letter+ ("-" letter+)*
  number (a number) = digit+ ("." digit+)? wordEnd
  text (a quoted text) = "\"" char* "\""
  char
    = "\\" ("\"" | "\\") -- escape
    | ~"\"" ~"\n" any    -- plain

  kw<word> = word wordEnd
  wordEnd (the end of the word) = ~(letter | "-")
  letter := "a".."z"
  space += "#" (~"\n" any)* -- comment
`;

/** The words with a meaning in the language, which can't be names. */
export const keywords = [
  ...new Set(
    [...productions.matchAll(/kw<"([a-z-]+)">/g)].map(([, word]) => word),
  ),
];

const grammar = ohm.grammar(`Rules {
  ${productions}
  keyword = ${keywords.map((word) => `kw<"${word}">`).join(" | ")}
}`);

/** A quoted text without its quotes and escapes. */
const unquote = (text: ohm.Node): string =>
  text.sourceString.slice(1, -1).replace(/\\(["\\])/g, "$1");

// A part that is one word, such as `contact`, is its own value.
const semantics = grammar.createSemantics().addOperation<unknown>("value", {
  Rule: (_rule, id, _on, body) => ({ id: id.sourceString, ...body.value() }),
  Body_formatPhone: (on, field, _do, action) => ({
    on: on.sourceString,
    field: field.sourceString,
    do: action.sourceString,
  }),
  Body_nameFromEmail: (on, field, _do, action, except) => ({
    on: on.sourceString,
    field: field.sourceString,
    do: action.sourceString,
    except: except.child(0)?.value() ?? [],
  }),
  Body_takeLabel: (on, field, _do, action) => ({
    on: on.sourceString,
    field: field.sourceString,
    do: action.sourceString,
  }),
  Body_set: (on, field, _when, _title, _has, words, _do, action, to) => ({
    on: on.sourceString,
    field: field.sourceString,
    when: { titleHas: words.value() },
    do: action.sourceString,
    to: to.sourceString,
  }),
  Body_review: (
    on,
    field,
    _when,
    _over,
    over,
    _do,
    action,
    by,
    _because,
    reason,
  ) => ({
    on: on.sourceString,
    field: field.sourceString,
    when: { over: Number(over.sourceString) },
    do: action.sourceString,
    ...(by.numChildren > 0 && { reviewer: by.child(0).value() }),
    reason: unquote(reason),
  }),
  Except: (_except, texts) => texts.value(),
  By: (_by, role) => role.sourceString,
  Texts: (texts) => texts.asIteration().children.map(unquote),
});

/** A rule as written, not yet checked, and where it starts. */
type Written = { rule: unknown; place: string };

/** The rules in a file's text, in order. Throws at the first typo, with its line and column. */
export function readRules(text: string, file: string): Written[] {
  const match = grammar.match(text);
  if (match.failed()) {
    const typo = match.shortMessage?.replace(", col ", ", column ");
    throw new Error(`${file} is wrong. ${typo}.`);
  }
  const [rules] = semantics(match).children;
  return rules.children.map((node: ohm.Node) => {
    const { lineNum, colNum } = node.source.getLineAndColumn();
    return { rule: node.value(), place: `Line ${lineNum}, column ${colNum}` };
  });
}

const quote = (text: string) => `"${text.replace(/["\\]/g, "\\$&")}"`;
const quoteAll = (texts: readonly string[]) => texts.map(quote).join(", ");

/** What follows a rule's field: its condition, if it has one, and its action. */
function bodyOf(rule: Rule): string[] {
  switch (rule.do) {
    case "format-phone":
    case "take-label":
      return [`do ${rule.do}`];
    case "name-from-email":
      return [
        rule.except.length > 0
          ? `do name-from-email except ${quoteAll(rule.except)}`
          : "do name-from-email",
      ];
    case "set":
      return [
        `when title has ${quoteAll(rule.when.titleHas)}`,
        `do set ${rule.to}`,
      ];
    case "review": {
      const by = rule.reviewer ? ` by ${rule.reviewer}` : "";
      // Every digit, since the language has no 1e+21.
      const over = rule.when.over.toLocaleString("en", {
        useGrouping: false,
        maximumFractionDigits: 20,
      });
      return [
        `when over ${over}`,
        `do review${by} because ${quote(rule.reason)}`,
      ];
    }
  }
}

/** Rules read from a file, as text that reads back as the same rules. */
export const printRules = (rules: readonly Rule[]): string =>
  rules
    .map((rule) =>
      [`rule ${rule.id}`, `on ${rule.on} ${rule.field}`, ...bodyOf(rule)].join(
        "\n  ",
      ),
    )
    .map((text) => `${text}\n`)
    .join("\n");
