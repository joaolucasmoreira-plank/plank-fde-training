import { describe, expect, it } from "vitest";
import { z } from "zod";

import { Email, kinds, schemas, type Kind } from "./document-model";

const samples: Record<Kind, Record<string, unknown>> = {
  invoice: {
    vendor: "Acme Plumbing",
    email: null,
    phone: "+1 207 555 0142",
    number: "INV-4411",
    issueDate: "2026-09-01",
    dueDate: "2026-10-01",
    currency: "USD",
    lines: [
      {
        description: "Pipe repair",
        quantity: 2,
        unitPrice: 500,
        amount: 1000,
      },
    ],
    subtotal: 1000,
    tax: 250,
    total: 1250,
    terms: "Net 30",
  },
  email: {
    from: "Dana Reyes <dana@example.com>",
    email: null,
    phone: "+1 207 555 0142",
    to: ["orders@workbot.example"],
    subject: "Chairs arrived broken",
    intent: "complaint",
    actions: ["Send replacements for the 3 broken chairs"],
    urgency: "high",
  },
  letter: {
    from: "Sam Ortiz",
    email: null,
    phone: "+1 207 555 0142",
    to: "Front desk",
    date: null,
    subject: "Visitor registration",
    summary: "A visitor registering for a site visit.",
    fields: [
      { label: "Visitor name", value: "Sam Ortiz" },
      { label: "Badge", value: null },
    ],
    requested: [],
  },
  job: {
    title: "Support engineer",
    company: "WorkBot",
    location: "Lisbon, Portugal",
    salary: { min: 40000, max: 55000, currency: "EUR", period: "year" },
    requirements: ["3 years of support work"],
    responsibilities: ["Answer tickets"],
    workplace: "hybrid",
  },
};

// A field to break in each kind: one whose value has a fixed set of
// choices, and one that holds a date, where the kind has one.
const enumField: Record<Kind, string> = {
  invoice: "currency",
  email: "intent",
  letter: "fields",
  job: "workplace",
};
const dateField: Partial<Record<Kind, string>> = {
  invoice: "dueDate",
  letter: "date",
};

type JsonSchema = {
  type?: string | string[];
  description?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  anyOf?: JsonSchema[];
  enum?: string[];
};

/** Every object in a JSON Schema, however deep. */
function objects(schema: JsonSchema): JsonSchema[] {
  const found = schema.properties === undefined ? [] : [schema];
  const children = [
    ...Object.values(schema.properties ?? {}),
    ...(schema.items === undefined ? [] : [schema.items]),
    ...(schema.anyOf ?? []),
  ];
  return [...found, ...children.flatMap(objects)];
}

/** Every enum in a JSON Schema, with the description that explains it. */
function enums(
  schema: JsonSchema,
  description?: string,
): Array<{ values: string[]; description?: string }> {
  const own = schema.description ?? description;
  const found =
    schema.enum === undefined
      ? []
      : [{ values: schema.enum, description: own }];
  const children = [
    ...Object.values(schema.properties ?? {}).map((child) => ({
      child,
      own: undefined,
    })),
    ...(schema.items === undefined
      ? []
      : [{ child: schema.items, own: undefined }]),
    ...(schema.anyOf ?? []).map((child) => ({ child, own })),
  ];
  return [...found, ...children.flatMap(({ child, own }) => enums(child, own))];
}

describe("schemas", () => {
  it("has exactly the 4 kinds", () => {
    expect(kinds).toEqual(["invoice", "email", "letter", "job"]);
    expect(Object.keys(schemas)).toEqual(kinds);
  });

  describe.each(kinds)("%s", (kind) => {
    const schema = schemas[kind];
    const sample = samples[kind];

    it("accepts a complete record", () => {
      expect(schema.parse(sample)).toEqual(sample);
    });

    it("rejects a record with a field missing", () => {
      for (const field of Object.keys(sample)) {
        const rest = { ...sample };
        delete rest[field];
        expect(schema.safeParse(rest).success, field).toBe(false);
      }
    });

    it("rejects a value outside its choices", () => {
      const field = enumField[kind];
      const broken =
        field === "fields"
          ? { ...sample, fields: [{ label: "Name" }] }
          : { ...sample, [field]: "somewhere" };
      expect(schema.safeParse(broken).success).toBe(false);
    });

    it.runIf(dateField[kind] !== undefined)(
      "rejects a date not written as YYYY-MM-DD",
      () => {
        const broken = { ...sample, [dateField[kind]!]: "October 1, 2026" };
        expect(schema.safeParse(broken).success).toBe(false);
      },
    );

    it("describes and requires every field, and describes every choice", () => {
      const json = z.toJSONSchema(schema) as JsonSchema;
      for (const object of objects(json)) {
        const names = Object.keys(object.properties!);
        expect(object.required).toEqual(names);
        for (const name of names) {
          expect(object.properties![name].description, name).toBeTruthy();
        }
      }
      for (const { values, description } of enums(json)) {
        for (const value of values) expect(description).toContain(value);
      }
    });
  });

  it("takes an invoice line that doesn't say what was sold", () => {
    const line = { description: null, quantity: 1, unitPrice: 50, amount: 50 };
    expect(
      schemas.invoice.safeParse({ ...samples.invoice, lines: [line] }).success,
    ).toBe(true);
  });

  it("calls an email that went wrong a complaint, even when it asks for a fix", () => {
    const intent = (z.toJSONSchema(Email) as JsonSchema).properties!.intent;
    expect(intent.description).toContain("something went wrong");
    expect(intent.description).toContain("even if it asks for a fix");
  });
});
