import { beforeEach, describe, expect, it, vi } from "vitest";

import { config } from "@/lib/config";
import { query } from "@/lib/db";
import { asOwner } from "@/lib/test-database";

import { giveRole, heldRoles, removeRole, reviewersOf } from "./roles";

const ada = "ada@example.com";
const grace = "grace@example.com";

vi.mock("@/lib/config", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/config")>();
  return {
    config: {
      ...actual.config,
      adminEmails: ["ada@example.com", "grace@example.com"],
    },
  };
});

beforeEach(() => asOwner("truncate roles"));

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
    expect(await heldRoles()).toEqual([first, second]);

    await removeRole(ada, "finance-lead");
    expect(await heldRoles()).toEqual([second]);
  });

  it("keeps a role as it was first given", async () => {
    await giveRole(ada, "finance-lead", grace);
    const before = await heldRoles();
    await giveRole(ada, "finance-lead", ada);

    expect(await heldRoles()).toEqual(before);
  });

  it("leaves out someone who is no longer an admin, until they are again", async () => {
    await giveRole(ada, "finance-lead", grace);
    const admins = config.adminEmails;
    vi.mocked(config).adminEmails = [grace];
    try {
      const held = await heldRoles();
      expect(held).toEqual([]);
      expect(reviewersOf(large, held)).toEqual({ emails: [grace], role: null });
    } finally {
      vi.mocked(config).adminEmails = admins;
    }
    expect(await heldRoles()).toHaveLength(1);
  });
});

describe("reviewersOf", () => {
  it("sends a large invoice to the finance leads, and all else to every admin", async () => {
    await giveRole(ada, "finance-lead", grace);
    const held = await heldRoles();
    const everyone = { emails: [ada, grace], role: null };

    expect(reviewersOf(large, held)).toEqual({
      emails: [ada],
      role: "finance lead",
    });
    expect(
      reviewersOf({ kind: "invoice", data: { total: 5000 } }, held),
    ).toEqual(everyone);
    expect(reviewersOf({ kind: "email", data: {} }, held)).toEqual(everyone);
    expect(reviewersOf({ kind: null, data: null }, held)).toEqual(everyone);
  });

  it("sends a large invoice to every admin while nobody holds the role", () => {
    expect(reviewersOf(large, [])).toEqual({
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
