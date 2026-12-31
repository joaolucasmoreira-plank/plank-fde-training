import { beforeEach, describe, expect, it } from "vitest";

import { query } from "@/lib/db";
import { adminEmails, changeLevel } from "@/lib/people";
import { asOwner, setPeople } from "@/lib/test-database";

import { giveRole, heldRoles, removeRole, reviewersOf } from "./roles";

const ada = "ada@example.com";
const grace = "grace@example.com";

beforeEach(async () => {
  await asOwner("truncate roles");
  await setPeople({ "ada@example.com": "admin", "grace@example.com": "admin" });
});

const large = { kind: "invoice", data: { total: 9000 } };

describe("heldRoles", () => {
  it("says who gave each role and when, and forgets a removed one", async () => {
    await giveRole(ada, "finance-lead", grace);
    await giveRole(grace, "finance-lead", grace);

    const now = expect.stringMatching(/^\d{4}-\d\d-\d\dT.*Z$/);
    const [first, second] = ["ada", "grace"].map((name) => ({
      email: `${name}@example.com`,
      role: "finance-lead",
      givenBy: grace,
      givenAt: now,
    }));
    expect(await heldRoles(await adminEmails())).toEqual([first, second]);

    await removeRole(ada, "finance-lead");
    expect(await heldRoles(await adminEmails())).toEqual([second]);
  });

  it("keeps a role as it was first given", async () => {
    await giveRole(ada, "finance-lead", grace);
    const before = await heldRoles(await adminEmails());
    await giveRole(ada, "finance-lead", ada);

    expect(await heldRoles(await adminEmails())).toEqual(before);
  });

  it("leaves out someone who is no longer an admin, until they are again", async () => {
    await giveRole(ada, "finance-lead", grace);
    await changeLevel(ada, "agent");
    expect(await heldRoles(await adminEmails())).toEqual([]);
    await changeLevel(ada, "admin");
    expect(await heldRoles(await adminEmails())).toHaveLength(1);
  });
});

const admins = [ada, grace];

describe("reviewersOf", () => {
  it("sends a large invoice to the finance leads, and all else to every admin", async () => {
    await giveRole(ada, "finance-lead", grace);
    const held = await heldRoles(await adminEmails());
    const everyone = { emails: [ada, grace], role: null };

    expect(reviewersOf(large, held, admins)).toEqual({
      emails: [ada],
      role: "finance lead",
    });
    expect(
      reviewersOf({ kind: "invoice", data: { total: 5000 } }, held, admins),
    ).toEqual(everyone);
    expect(reviewersOf({ kind: "email", data: {} }, held, admins)).toEqual(
      everyone,
    );
    expect(reviewersOf({ kind: null, data: null }, held, admins)).toEqual(
      everyone,
    );
  });

  it("sends a large invoice to every admin while nobody holds the role", () => {
    expect(reviewersOf(large, [], admins)).toEqual({
      emails: [ada, grace],
      role: null,
    });
  });
});

it("keeps the roles out of the database MCP server's reach", async () => {
  const { schema } = await import("./schema");
  await asOwner(`do $$ begin
    if not exists (select from pg_roles where rolname = 'workbot_readonly') then
      create role workbot_readonly;
    end if;
  end $$`);
  await asOwner("grant select on roles, requests to workbot_readonly");
  await asOwner(...schema);

  expect(
    await query(`select
      has_table_privilege('workbot_readonly', 'roles', 'select') as roles,
      has_table_privilege('workbot_readonly', 'requests', 'select') as requests`),
  ).toEqual([{ roles: false, requests: true }]);
});
