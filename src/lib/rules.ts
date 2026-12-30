// The rules that clean contacts and tickets as they're saved, and flag
// invoices, with no model: the product's in content/rules.json, which name no
// team or role, then the customer's, beside its file in content/customers. A
// wrong file throws as this module loads, which fails the build and every
// program that reads it. Rules run in that order. src/lib/db.ts reaches this
// file, so it can't import that one, and everything goes by relative path.

import { z } from "zod";

import file from "../../content/rules.json" with { type: "json" };

import { checkFile } from "./check-file.ts";
import { config } from "./config.ts";
import { customer, readCustomerFile } from "./customer.ts";

const id = z
  .string()
  .regex(/^[a-z]+(-[a-z]+)*$/, "Use words like team-finance");

const Rule = z.discriminatedUnion(
  "do",
  [
    /** Writes a phone in the international format. */
    z.strictObject({
      id,
      on: z.literal("contact"),
      field: z.literal("phone"),
      do: z.literal("format-phone"),
    }),
    /** Names the company of a contact without one after its email's domain. */
    z.strictObject({
      id,
      on: z.literal("contact"),
      field: z.literal("company"),
      do: z.literal("name-from-email"),
      /** Domains anyone can get an address at, which name no company. */
      except: z.array(z.string().regex(/^[a-z0-9.-]+$/, "Use a domain")),
    }),
    /** Takes the team from a label that is a team's name. */
    z.strictObject({
      id,
      on: z.literal("ticket"),
      field: z.literal("team"),
      do: z.literal("take-label"),
    }),
    /** Sets the team when the title has one of the words, whole. */
    z.strictObject({
      id,
      on: z.literal("ticket"),
      field: z.literal("team"),
      when: z.strictObject({
        titleHas: z
          .array(
            z.string().regex(/^[\p{Ll}\p{N}]+$/u, "Use one lowercase word"),
          )
          .min(1),
      }),
      do: z.literal("set"),
      to: z.enum(
        customer.teams.map((team) => team.id),
        { error: ({ input }) => `There is no team "${input}"` },
      ),
    }),
    /** Marks an invoice's total for a person to check. */
    z.strictObject({
      id,
      on: z.literal("invoice"),
      field: z.literal("total"),
      when: z.strictObject({ over: z.number().nonnegative() }),
      do: z.literal("review"),
      /** The role whose holders review it. Without one, any admin does. */
      reviewer: z
        .enum(
          customer.roles.map((role) => role.id),
          { error: ({ input }) => `There is no role "${input}"` },
        )
        .optional(),
      /** Why, as a sentence the reviewer reads. */
      reason: z.string().trim().min(1),
    }),
  ],
  { error: "There is no such action" },
);

/** Rules after `earlier` ones, whose ids they can't take. */
const RulesAfter = (earlier: readonly z.infer<typeof Rule>[]) =>
  z.array(Rule).superRefine((rules, context) => {
    const seen = new Set(earlier.map((rule) => rule.id));
    rules.forEach(({ id }, index) => {
      if (seen.has(id)) {
        context.addIssue({
          code: "custom",
          path: [index, "id"],
          message: `The rule "${id}" is named twice`,
        });
      }
      seen.add(id);
    });
  });
type Rules = z.infer<typeof Rule>[];

/** A file's contents as rules, to run after `earlier`. Throws with every problem and where it is. */
export const parseRules = (
  contents: unknown,
  file: string,
  earlier: Rules = [],
): Rules => checkFile(RulesAfter(earlier), contents, file);

const product = parseRules(file, "content/rules.json");
const own = `${config.customer}.rules.json`;
export const rules = [
  ...product,
  ...parseRules(readCustomerFile(own), `content/customers/${own}`, product),
];

/** What a rule changed: the field's value before and after. */
export const Change = z.object({
  rule: z.string(),
  field: z.string(),
  before: z.string().nullable(),
  after: z.string(),
});
export type Change = z.infer<typeof Change>;

/**
 * A phone in the international format, such as +12095550147, or null when it
 * isn't sure to be one: it needs a country code, or North America's 10 digits
 * grouped 3, 3 and 4, or not grouped.
 */
function internationalPhone(phone: string): string | null {
  if (/^\(?\+[\d\s().–-]+$/.test(phone)) {
    // Whether to dial a 0 written as (0) depends on the country: Italy keeps
    // it, the United Kingdom drops it.
    if (phone.includes("(0)")) return null;
    const digits = phone.replace(/\D/g, "");
    return /^(1[2-9]\d{2}[2-9]\d{6}|[2-9]\d{7,14})$/.test(digits)
      ? `+${digits}`
      : null;
  }
  const grouped = /^(\(\d{3}\)[\s.–-]*|\d{3}[\s.–-]+)\d{3}[\s.–-]+\d{4}$/.test(
    phone,
  );
  const digits = phone.replace(/\D/g, "");
  return (grouped || phone === digits) && /^[2-9]\d{2}[2-9]\d{6}$/.test(digits)
    ? `+1${digits}`
    : null;
}

/** "Brightline Retail" for brightline-retail.example, or null for a domain with more than 2 parts. */
function companyOf(email: string, except: readonly string[]): string | null {
  const domain = email.slice(email.lastIndexOf("@") + 1);
  const [name, ...rest] = domain.split(".");
  if (rest.length !== 1 || except.includes(domain)) return null;
  // xn-- starts a name in another alphabet, encoded.
  if (!/^[a-z0-9-]+$/.test(name) || name.startsWith("xn--")) return null;
  const words = name.split("-").filter(Boolean);
  return (
    words.map((word) => word[0].toUpperCase() + word.slice(1)).join(" ") || null
  );
}

/** The fields the contact rules read and change. */
type ContactFields = {
  company: string | null;
  email: string | null;
  phone: string | null;
};

/**
 * A contact's company and phone after the rules, and what they changed. Given
 * a saved contact with its `changes`, the rules start again from the values
 * before them, so running them twice changes nothing.
 */
export function cleanContact(
  { company, email, phone }: ContactFields,
  earlier: readonly Change[] = [],
): { company: string | null; phone: string | null; changes: Change[] } {
  const given = { company, phone };
  for (const { field, before } of earlier) {
    if (field === "company" || field === "phone") given[field] = before;
  }
  const clean = { ...given, changes: [] as Change[] };
  for (const rule of rules) {
    if (rule.on !== "contact") continue;
    const before = clean[rule.field];
    const after =
      rule.do === "format-phone"
        ? before && internationalPhone(before)
        : !before && email
          ? companyOf(email, rule.except)
          : null;
    if (!after || after === before) continue;
    clean[rule.field] = after;
    clean.changes.push({ rule: rule.id, field: rule.field, before, after });
  }
  return clean;
}

/** The team the first rule that fits gives a ticket without one, by its labels and its title, never its text. */
export function teamOf({
  title,
  labels,
}: {
  title: string;
  labels: readonly string[];
}): { team: string | null; changes: Change[] } {
  const words = new Set(title.toLowerCase().match(/[\p{L}\p{N}]+/gu));
  const names = labels.map((label) => label.trim().toLowerCase());
  for (const rule of rules) {
    if (rule.on !== "ticket") continue;
    const team =
      rule.do === "set"
        ? rule.when.titleHas.some((word) => words.has(word)) && rule.to
        : names
            .map((name) =>
              customer.teams.find(
                ({ id, label }) => name === id || name === label.toLowerCase(),
              ),
            )
            .find(Boolean)?.id;
    if (team) {
      return {
        team,
        changes: [{ rule: rule.id, field: "team", before: null, after: team }],
      };
    }
  }
  return { team: null, changes: [] };
}

type Document = { kind: string | null; data: Record<string, unknown> | null };

/** The first rule that wants a person to check a document, which decides both why and who. */
function reviewRule({ kind, data }: Document, from: Rules) {
  for (const rule of from) {
    if (rule.on !== kind || rule.do !== "review") continue;
    const value = data?.[rule.field];
    if (typeof value === "number" && value > rule.when.over) return rule;
  }
}

/** Why the rules want a person to check a document, by field. Empty for most. */
export function reviewReasons(
  document: Document,
  from = rules,
): Record<string, string> {
  const rule = reviewRule(document, from);
  return rule ? { [rule.field]: rule.reason } : {};
}

/** The role whose holders review a document, if the rule that flags it names one. */
export const reviewerRole = (
  document: Document,
  from = rules,
): string | undefined => reviewRule(document, from)?.reviewer;

/** The fields to check: those the model was unsure of, and those the rules flag. */
export const withReasons = (
  review: readonly string[],
  reasons: Record<string, string>,
) => [...new Set([...review, ...Object.keys(reasons)])];
