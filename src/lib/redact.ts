// Replaces personal data in a text with labels, with patterns and no model.
// Names and addresses have no pattern, so they stay. src/lib/db.ts imports
// this file, so it can't import that one.

// An error can quote JSON or a link, where a line break is written \n, a space
// %20 and a special character \u00a0.

const escaped = String.raw`(?<=\\[nrt]|\\u[\dA-Fa-f]{4}|%[\dA-Fa-f]{2})`;
// Where a value can start: not inside a word or a number.
const start = String.raw`(?:(?<!\w|\d[.-])|${escaped})`;
const end = String.raw`(?!\w|[.-]\d)`;
const hyphen = String.raw`(?:[-\u2010-\u2015]|\\u201[0-5])`;
const separator = String.raw`(?:${hyphen}|[ \t\u00a0\u202f.+]|%20|\\u(?:00a0|202f))`;
const gap = `${separator}{1,3}`;
// Between a phone's digits. A + after a space starts the next phone.
const inPhone = String.raw`(?:(?!(?:[ \t\u00a0\u202f]|%20)\+)(?:[()]|%2[89]|${separator})){0,3}`;

// Not inside a name with hyphens either. "sk-" and "pa-" are short, so what
// follows them needs a digit, or the stars of a masked key.
const keys = new RegExp(
  String.raw`(?:(?<![\w.-])|${escaped})(?:(?:sk|pa)-(?=[\w.*-]*[\d*])|AIza|AQ\.|BSA|eyJ|github_pat_|gh[a-z]_|ph[a-z]_|wb_|signkey-)[\w.*-]{15,}[\w*]`,
  "g",
);
// A key with no known start, after the words that announce one. It has a digit,
// or is long with small and capital letters, so "API key: authentication_error"
// and "API key: ANTHROPIC_API_KEY" stay.
const announced =
  /((?:[Bb]earer|BEARER|[Aa][Pp][Ii][ _-]?[Kk][Ee][Yy](?: provided)?)(?:[\s:=\\"'[]|%20|%22|%3[ADad])+)(?=[\w.~+/*=-]*\d|(?=[\w.~+/*=-]{16})(?=[\w.~+/*=-]*[a-z])[\w.~+/*=-]*[A-Z])[\w.~+/*=-]{8,}/g;
// %40 is an @ in a link.
const emails =
  /[\p{L}\p{N}._%+'-]{1,64}(?:@|%40)[\p{L}\p{N}.-]{1,253}\.\p{L}{2,}/gu;
// The networks' numbers start with 2 to 6, which leaves timestamps out.
const cards = new RegExp(
  String.raw`(?:${start}|(?<=-))(?:[2-6]\d{12,18}|[2-6]\d{3}(${separator})\d{4}\1\d{4}\1\d{4}|3\d{3}(${separator})\d{6}\2\d{4,5})${end}`,
  "gi",
);
const ssns = new RegExp(
  String.raw`${start}\d{3}${hyphen}\d{2}${hyphen}\d{4}${end}`,
  "gi",
);
// Digits alone could be an order's number, so they stay.
const phones = new RegExp(
  [
    // With a country code, unless it's a decimal, such as +12500000.00, or a
    // date after a + in a link.
    String.raw`(?<!\d)(?:\+|%2B)(?!\d+\.\d+(?!\.?\d)|\d{4}-\d{2}-\d{2})(?:1(?:${inPhone}\d){10}|[1-9](?:${inPhone}\d){7,14})(?!\d)`,
    // With an area code in brackets.
    String.raw`(?:1${gap})?(?:\(|%28)\d{2,4}(?:\)|%29)${separator}{0,3}\d{3,5}${gap}\d{4}(?!\d)`,
    // North America's 3, 3 and 4 digits, with or without an extension.
    String.raw`${start}(?:1${gap})?[2-9]\d{2}${gap}[2-9]\d{2}${gap}\d{4}(?:x\d+)?${end}`,
    // Brazil's mobiles, then the countries that dial a 0 first. A year in it
    // makes it an invoice's number, such as 0042-2026-0001.
    String.raw`${start}\d{2}${gap}9\d{4}${gap}\d{4}${end}`,
    String.raw`${start}0\d{1,4}${gap}(?!(?:19|20)\d{2})\d{3,4}${gap}(?!(?:19|20)\d{2})\d{3,4}${end}`,
  ].join("|"),
  "gi",
);

/** Whether a number passes the checksum every card number does (Luhn's). */
function isCard(text: string): boolean {
  // An encoded separator, such as %20, has digits of its own.
  const digits = text.replace(new RegExp(separator, "gi"), "");
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    const digit = Number(digits[digits.length - 1 - i]);
    sum += i % 2 === 0 ? digit : digit > 4 ? digit * 2 - 9 : digit * 2;
  }
  return sum % 10 === 0;
}

function replaceCards(text: string): string {
  let clean = "";
  let from = 0;
  cards.lastIndex = 0;
  for (let match; (match = cards.exec(text));) {
    if (isCard(match[0])) {
      clean += `${text.slice(from, match.index)}[card]`;
      from = cards.lastIndex;
    } else {
      // A card can start inside what isn't one: "5000 4111 1111 1111 1111".
      cards.lastIndex = match.index + 1;
    }
  }
  return clean + text.slice(from);
}

/** The text with its API keys, emails, card numbers, US Social Security numbers and phones as labels, such as `[email]`. */
export function redact(text: string): string {
  return replaceCards(
    text
      .replace(keys, "[key]")
      .replace(announced, "$1[key]")
      .replace(emails, "[email]"),
  )
    .replace(ssns, "[ssn]")
    .replace(phones, "[phone]");
}

export const maxErrorLength = 500;

/** Drops the end of a cleaned text that was cut: half an email fits no pattern. */
const dropCutEnd = (clean: string) =>
  clean
    .slice(0, -40)
    .replace(/\s\S{0,100}$/, "")
    // Half an emoji, which Postgres refuses.
    .replace(/[\uD800-\uDBFF]$/, "");

/** An error's text as a trace keeps it: cleaned, then cut. */
export function traceError(text: string): string {
  // A provider can quote a whole prompt, and only the start is kept.
  const most = 20 * maxErrorLength;
  const clean = redact(text.slice(0, most));
  return (text.length > most ? dropCutEnd(clean) : clean).slice(
    0,
    maxErrorLength,
  );
}

/**
 * Cleans the errors saved in traces before they were cleaned on the way in.
 * Never throws: they mustn't keep the database from opening, and the next
 * time it opens tries again.
 */
export async function cleanSavedErrors(
  run: (
    text: string,
    params: readonly unknown[],
  ) => Promise<Record<string, unknown>[]>,
): Promise<void> {
  try {
    const rows = await run(
      "select id, error from traces where error is not null and not redacted",
      [],
    );
    if (rows.length === 0) return;
    const cleaned = rows.map(({ id, error }) => {
      const text = String(error);
      const clean = redact(text);
      const wasCut = text.length >= maxErrorLength;
      return { id, error: wasCut ? dropCutEnd(clean) : clean };
    });
    await run(
      // As text first: postgres.js would encode the JSON a second time.
      `update traces set error = cleaned.error, redacted = true
       from jsonb_to_recordset($1::text::jsonb) as cleaned (id uuid, error text)
       where traces.id = cleaned.id and not redacted`,
      [JSON.stringify(cleaned)],
    );
  } catch (error) {
    console.error("Couldn't clean the errors saved in traces.", error);
  }
}
