import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";

import { RolesCard } from "@/components/roles-card";
import type { User } from "@/lib/auth";
import { query } from "@/lib/db";
import { asOwner } from "@/lib/test-database";
import { giveRole } from "@/lib/roles";

const requireAdmin = vi.hoisted(() =>
  vi.fn<(path: string) => Promise<User>>(async () => ({
    email: "ada@example.com",
    name: "Ada",
    admin: true,
  })),
);
vi.mock("@/lib/auth", () => ({ requireAdmin }));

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

it("lists every admin, with who gave each role and when", async () => {
  await giveRole("ada@example.com", "finance-lead", "grace@example.com");
  await query("update roles set given_at = '2025-12-29T14:02:00Z'");

  const [, ada, grace] = renderToStaticMarkup(await RolesCard()).split("<li");

  expect(ada).toContain("ada@example.com");
  expect(ada.replace(/<[^>]*>/g, "")).toContain(
    "Finance lead, given by grace@example.com on 29 December 2025 at 14:02 UTC",
  );
  expect(ada).toContain(">Remove finance lead<");
  expect(ada).toContain('value="remove"');
  expect(grace).toContain("Not a finance lead");
  expect(grace).toContain(">Make finance lead<");
  expect(grace).toContain('value="give"');
});

it("needs an admin", async () => {
  requireAdmin.mockRejectedValueOnce(new Error("NEXT_HTTP_ERROR_FALLBACK;404"));
  await expect(RolesCard()).rejects.toThrow("404");
  expect(requireAdmin).toHaveBeenLastCalledWith("/admin/settings");
});
