import { beforeEach, describe, expect, it } from "vitest";

import { query } from "@/lib/db";
import { asOwner, setPeople } from "@/lib/test-database";

import {
  addPerson,
  adminEmails,
  changeLevel,
  listPeople,
  NewPerson,
  personOf,
  removePerson,
} from "./people";

const ada = "ada@example.com";
const bo = "bo@example.com";
const last = "The last admin can't be removed";

const levelsNow = async () =>
  Object.fromEntries((await listPeople()).map((p) => [p.email, p.level]));

beforeEach(() => setPeople({ [bo]: "viewer", [ada]: "admin" }));

describe("the list of people", () => {
  it("adds, finds and lists people by name, and refuses one twice", async () => {
    const cy = {
      email: "cy@example.com",
      name: "abe Cy",
      level: "agent",
    } as const;
    await addPerson(cy);
    await expect(addPerson({ ...cy, level: "admin" })).rejects.toThrow(
      "cy@example.com is already on the list.",
    );

    expect((await listPeople()).map(({ name }) => name)).toEqual([
      "abe Cy",
      "Ada",
      "Bo",
    ]);
    expect(await personOf(cy.email)).toEqual(cy);
    expect(await personOf("eve@example.com")).toBeNull();
    expect(await adminEmails()).toEqual([ada]);
  });

  it("changes a level and removes someone", async () => {
    await changeLevel(bo, "agent");
    expect(await levelsNow()).toEqual({ [ada]: "admin", [bo]: "agent" });
    await removePerson(bo);
    expect(await levelsNow()).toEqual({ [ada]: "admin" });
    for (const change of [changeLevel(bo, "agent"), removePerson(bo)]) {
      await expect(change).rejects.toThrow(`${bo} isn't on the list.`);
    }
  });

  it("keeps the last admin", async () => {
    await changeLevel(ada, "admin");
    await expect(changeLevel(ada, "agent")).rejects.toThrow(last);
    await expect(removePerson(ada)).rejects.toThrow(last);
    expect(await adminEmails()).toEqual([ada]);

    await changeLevel(bo, "admin");
    await changeLevel(ada, "viewer");
    expect(await adminEmails()).toEqual([bo]);
  });

  it("keeps one admin when 2 lower or remove each other at once", async () => {
    await changeLevel(bo, "admin");
    const done = await Promise.allSettled([
      changeLevel(bo, "agent"),
      removePerson(ada),
    ]);
    expect(done.map(({ status }) => status).sort()).toEqual([
      "fulfilled",
      "rejected",
    ]);
    expect(await adminEmails()).toHaveLength(1);
  });

  it("stays out of the database MCP server's reach", async () => {
    const { schema } = await import("./schema");
    await asOwner(`do $$ begin
      if not exists (select from pg_roles where rolname = 'workbot_readonly') then
        create role workbot_readonly;
      end if;
    end $$`);
    await asOwner("grant select on people to workbot_readonly");
    await asOwner(...schema);
    expect(
      await query(
        "select has_table_privilege('workbot_readonly', 'people', 'select') as reads",
      ),
    ).toEqual([{ reads: false }]);
  });
});

describe("NewPerson", () => {
  it("trims, and keeps the email in lower case", () => {
    expect(
      NewPerson.parse({
        email: " Ana@Example.com ",
        name: " Ana ",
        level: "agent",
      }),
    ).toEqual({ email: "ana@example.com", name: "Ana", level: "agent" });
  });

  it.each([
    [{ email: "@example.com" }, "Write a valid email."],
    [{ name: " " }, "Write a name."],
    [{ name: "a".repeat(101) }, "Keep the name under 101 characters."],
    [{ level: "owner" }, "Choose a level: viewer, agent, admin."],
  ])("refuses %j", (change, message) => {
    const input = { email: ada, name: "Ada", level: "admin", ...change };
    expect(NewPerson.safeParse(input).error?.issues[0].message).toBe(message);
  });
});
