import { z } from "zod";

import type { Level } from "./levels.ts";

// What an entity is: a kind of record described by a file in content/entities.
// `pnpm generate` reads those files and writes the code that uses this module.
// docs/config.md says how to add one. The generator runs this file in Node.

/** A record's own columns, `tenant` included, and those Postgres gives every table: no field can have one of these names. */
const builtIn = [
  ...["id", "createdAt", "seq", "tenant"],
  ...["ctid", "xmin", "xmax", "cmin", "cmax", "tableoid"],
];

const words = z
  .string()
  .max(40)
  .regex(/^[a-z][a-z0-9]*(-[a-z][a-z0-9]*)*$/, {
    error: "Use lowercase words joined by hyphens, such as service-contract",
  });
const label = z.string().trim().min(1).max(60);

const base = {
  name: z
    .string()
    // Its column has an underscore per capital, and Postgres cuts a name at 63.
    .max(30)
    .regex(/^[a-z][a-z0-9]*([A-Z][a-z0-9]*)*$/, {
      error: "Use camelCase, such as paymentTerms",
    })
    // What every JavaScript object has, such as `constructor`, is taken too.
    .refine((name) => !builtIn.includes(name) && !(name in {}), {
      error: "WorkBot already uses this name",
    }),
  label,
  required: z.boolean().optional(),
};

const Field = z.discriminatedUnion("type", [
  z.strictObject({
    ...base,
    type: z.literal("text"),
    /** The most characters it takes: 200, or 2,000 with several lines, when it isn't given. */
    maxLength: z.int().min(1).max(10_000).optional(),
    /** Whether it takes several lines. */
    multiline: z.boolean().optional(),
  }),
  z.strictObject({ ...base, type: z.literal("email") }),
  z.strictObject({ ...base, type: z.literal("phone") }),
  z
    .strictObject({
      ...base,
      type: z.literal("choice"),
      /** Each option as it's saved and shown. */
      options: z.array(label).min(1),
      default: z.string().optional(),
    })
    .refine((field) => new Set(field.options).size === field.options.length, {
      error: "Two options are the same",
      path: ["options"],
    })
    .refine(
      (field) =>
        field.default === undefined || field.options.includes(field.default),
      { error: "The default isn't one of the options", path: ["default"] },
    )
    .refine((field) => !(field.required && field.default !== undefined), {
      error: "A required field can't have a default",
      path: ["default"],
    }),
]);
export type Field = z.infer<typeof Field>;

/** A description, as its file has it. */
export const Entity = z.strictObject({
  /** One record, such as vendor. */
  name: words,
  /** Several, such as vendors. Names the table and the addresses. */
  plural: words.refine(
    // The proxy skips paths that start with api, and the rest are Postgres's
    // or pgvector's own names.
    (plural) =>
      !/^(api|pg-)|-(pkey|key|seq|idx)$|^(vector|halfvec|sparsevec)$/.test(
        plural,
      ),
    { error: "WorkBot can't use this name for a page or a table" },
  ),
  /** The page's title and its link, such as Vendors. */
  label,
  /** Who the records are for: admins only, or everyone who may sign in (`levelsOf`). */
  access: z.enum(["admin", "user"]),
  fields: z
    .array(Field)
    .max(30)
    .refine((fields) => fields.some((field) => field.required), {
      error: "At least one field must be required",
    })
    .superRefine((fields, context) => {
      const names = fields.map(({ name }) => name);
      for (const name of new Set(names)) {
        if (names.indexOf(name) === names.lastIndexOf(name)) continue;
        context.addIssue(`Two fields are named ${name}`);
      }
      // The table's headers, which ends with when each record was added.
      const labels = [...fields.map(({ label }) => label), "Added"];
      for (const label of new Set(labels)) {
        if (labels.indexOf(label) === labels.lastIndexOf(label)) continue;
        context.addIssue(`Two columns are labeled ${label}`);
      }
    }),
});
export type Entity = z.infer<typeof Entity>;

/** Where an entity's page is. Its API is at the same path under /api. */
export function pagePath({ access, plural }: Entity): string {
  return access === "admin" ? `/admin/${plural}` : `/${plural}`;
}

/** The levels that reading an entity's records and adding one need. */
export const levelsOf = ({ access }: Entity): { read: Level; add: Level } =>
  access === "admin"
    ? { read: "admin", add: "admin" }
    : { read: "viewer", add: "agent" };

/** The name of an entity's table. */
export const tableOf = ({ plural }: Entity) => plural.replaceAll("-", "_");

/** The name of a field's column: paymentTerms is in payment_terms. */
export const columnOf = ({ name }: Field) =>
  name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);

/**
 * The statements that make an entity's table, or add the columns it lacks. The
 * columns are plain text, with no check, so a change to a field never fails on
 * the records already saved: `inputSchema` checks each new one.
 */
export function tableStatements(entity: Entity): string[] {
  const table = `"${tableOf(entity)}"`;
  const columns = entity.fields.map(
    (field) => `add column if not exists "${columnOf(field)}" text`,
  );
  return [
    `create table if not exists ${table} (
      id uuid primary key default gen_random_uuid(),
      created_at timestamptz not null default now(),
      seq bigint generated always as identity
    )`,
    `alter table ${table} ${columns.join(", ")}`,
  ];
}

/** The most characters a field takes. */
export function maxLengthOf(field: Field): number {
  switch (field.type) {
    case "text":
      return field.maxLength ?? (field.multiline ? 2_000 : 200);
    case "email":
      return 254;
    case "phone":
      return 40;
    case "choice":
      return Math.max(...field.options.map((option) => option.length));
  }
}

const digitsIn = (phone: string) => phone.replace(/\D/g, "").length;

function valueSchema(field: Field) {
  // Mid-sentence, so in lowercase, unless it starts with an acronym.
  const name = /^.[A-Z]/.test(field.label)
    ? field.label
    : field.label[0].toLowerCase() + field.label.slice(1);
  if (field.type === "choice") {
    return z.enum(field.options, { error: `Choose the ${name}.` });
  }
  const max = maxLengthOf(field);
  const text = z
    .string({ error: `Enter the ${name}.` })
    .trim()
    .min(1, { error: `Enter the ${name}.`, abort: true })
    .max(
      max,
      `Keep the ${name} to ${max.toLocaleString("en-US")} characters or fewer.`,
    )
    // Postgres can't store it.
    .refine((value) => !value.includes("\0"), "Remove the null character.")
    // Half of an emoji's code, which would be saved as another character.
    .refine((value) => value.isWellFormed(), "Remove the broken character.");
  switch (field.type) {
    case "text":
      return text;
    case "email":
      return text.regex(z.regexes.email, `Enter a valid email address.`);
    case "phone":
      return text.refine(
        (value) =>
          /^\(?\+?[\d ()./-]+$/.test(value) &&
          digitsIn(value) >= 7 &&
          digitsIn(value) <= 15,
        "Enter a valid phone number.",
      );
  }
}

/** What someone sends to add a record. A field they leave out gets its default, if it has one. */
export function inputSchema(entity: Entity) {
  return z.strictObject(
    Object.fromEntries(
      entity.fields.map((field) => {
        const value = valueSchema(field);
        if (field.required) return [field.name, value];
        return [
          field.name,
          field.type === "choice" && field.default !== undefined
            ? value.default(field.default)
            : value.optional(),
        ];
      }),
    ),
  );
}

/** A saved record. A field it was saved without is null. */
export type EntityRecord = { id: string; createdAt: string } & Record<
  string,
  string | null
>;
