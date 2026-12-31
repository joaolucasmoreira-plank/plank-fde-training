import { beforeEach, describe, expect, it } from "vitest";

import { query } from "@/lib/db";
import { asOwner } from "@/lib/test-database";
import { type Entity, inputSchema, tableStatements } from "@/lib/entity";
import { addRecord, createRecord, listRecords } from "@/lib/entity-store";
import { schema } from "@/lib/schema";

const name = {
  name: "name",
  label: "Name",
  type: "text",
  required: true,
} as const;
const size = {
  name: "bagSize",
  label: "Bag size",
  type: "choice",
  options: ["Small", "Large"],
  default: "Small",
} as const;

const bag = (...fields: unknown[]) =>
  ({
    name: "bag",
    plural: "bags",
    label: "Bags",
    access: "admin",
    fields,
  }) as Entity;

/** Opens the database for an entity, as a deploy with its description does. */
async function open(entity: Entity) {
  await asOwner(...tableStatements(entity), ...schema);
}

beforeEach(async () => {
  await asOwner("drop table if exists bags");
  await asOwner("truncate rate_limits");
});

describe("records already saved", () => {
  it("still show when a field is added, even a required one", async () => {
    await open(bag(name));
    await createRecord(bag(name), { name: "Old" });

    const owner = { ...name, name: "owner", label: "Owner" };
    const next = bag(name, size, owner);
    await open(next);
    await open(next);
    await createRecord(next, { name: "New", owner: "Ana" });

    expect(await listRecords(next)).toMatchObject([
      { name: "New", bagSize: "Small", owner: "Ana" },
      { name: "Old", bagSize: null, owner: null },
    ]);
  });

  it("still show when a field is removed, which keeps its data", async () => {
    await open(bag(name, size));
    const old = await createRecord(bag(name, size), { name: "Old" });

    await open(bag(name));
    await createRecord(bag(name), { name: "New" });
    const [, listed] = await listRecords(bag(name));
    expect(listed).toEqual({
      id: old.id,
      createdAt: old.createdAt,
      name: "Old",
    });

    await open(bag(name, size));
    expect(await listRecords(bag(name, size))).toMatchObject([
      { name: "New", bagSize: null },
      { name: "Old", bagSize: "Small" },
    ]);
  });

  it("still show when an option is removed, which new ones can't have", async () => {
    await open(bag(name, size));
    await createRecord(bag(name, size), { name: "Old" });

    const next = bag(name, {
      ...size,
      options: ["Large", "Huge"],
      default: "Huge",
    });
    await open(next);
    await expect(
      createRecord(next, { name: "New", bagSize: "Small" }),
    ).rejects.toThrow("Choose the bag size.");
    await createRecord(next, { name: "New" });
    expect(await listRecords(next)).toMatchObject([
      { bagSize: "Huge" },
      { bagSize: "Small" },
    ]);
  });
});

it("lists the 100 latest, newest first", async () => {
  await open(bag(name));
  await query(
    `insert into bags (name) select 'Bag ' || n from generate_series(1, 101) as n`,
  );
  const listed = await listRecords(bag(name));
  expect(listed).toHaveLength(100);
  expect(listed[0].name).toBe("Bag 101");
  expect(listed[99].name).toBe("Bag 2");
});

it("adds 30 records per person in 10 minutes, and counts each person alone", async () => {
  await open(bag(name));
  // Every other one to another entity: the limit counts them together.
  const others: Entity = { ...bag(name), name: "case", plural: "cases" };
  await open(others);
  let turn = 0;
  const add = (email: string) =>
    addRecord(turn++ % 2 ? others : bag(name), { name: "A" }, email);
  for (let n = 0; n < 30; n++)
    expect(await add("ana@x.example")).toMatchObject({ ok: true });
  expect(await add("ana@x.example")).toEqual({
    ok: false,
    retryAfter: expect.any(Number),
  });
  expect(await add("bo@x.example")).toMatchObject({ ok: true });
  const saved = await query("select from bags union all select from cases");
  expect(saved).toHaveLength(31);
});

describe("inputSchema", () => {
  const all = bag(
    name,
    { name: "email", label: "Email", type: "email" },
    { name: "phone", label: "VAT phone", type: "phone" },
    size,
    { name: "notes", label: "Notes", type: "text", multiline: true },
    { name: "code", label: "Code", type: "text", maxLength: 3 },
  );
  const messages = (input: unknown) =>
    inputSchema(all)
      .safeParse(input)
      .error?.issues.map(({ path, message }) => [...path, message].join(": "));

  it("trims, fills in the default and leaves out what isn't sent", () => {
    expect(
      inputSchema(all).parse({ name: " A ", phone: "+44 (0)20 7946-0958" }),
    ).toEqual({ name: "A", phone: "+44 (0)20 7946-0958", bagSize: "Small" });
  });

  it.each([
    [{}, "name: Enter the name."],
    [{ name: "  " }, "name: Enter the name."],
    [{ name: 1 }, "name: Enter the name."],
    [
      { name: "a".repeat(201) },
      "name: Keep the name to 200 characters or fewer.",
    ],
    [
      { name: "A", notes: "a".repeat(2001) },
      "notes: Keep the notes to 2,000 characters or fewer.",
    ],
    [
      { name: "A", code: "abcd" },
      "code: Keep the code to 3 characters or fewer.",
    ],
    [{ name: "A\0" }, "name: Remove the null character."],
    [{ name: "A\ud83d" }, "name: Remove the broken character."],
    [{ name: "A", email: "ana@" }, "email: Enter a valid email address."],
    [{ name: "A", phone: "" }, "phone: Enter the VAT phone."],
    [{ name: "A", phone: "123456" }, "phone: Enter a valid phone number."],
    [
      { name: "A", phone: "1234567890123456" },
      "phone: Enter a valid phone number.",
    ],
    [
      { name: "A", phone: "555 0147 ext 5" },
      "phone: Enter a valid phone number.",
    ],
    [{ name: "A", bagSize: "Huge" }, "bagSize: Choose the bag size."],
    [{ name: "A", emial: "a@b.example" }, 'Unrecognized key: "emial"'],
  ])("refuses %j", (input, message) => {
    expect(messages(input)).toEqual([message]);
  });
});
