import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

import { People } from "@/components/people";
import { query } from "@/lib/db";
import { setPeople } from "@/lib/test-database";

vi.mock("@/lib/auth", () => ({ requireUser: async () => {} }));
vi.mock("@/lib/github-token-actions", () => ({ revokeGitHub: async () => {} }));
vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("next/cache", () => ({ refresh: () => {} }));

it("has a form that adds someone, as a viewer by default, and a row for each person", async () => {
  await setPeople({ "bo@example.com": "agent", "ada@example.com": "admin" });
  await query(
    `insert into github_tokens (email, sealed, key_id, last4)
     values ('ada@example.com', 'sealed', 'k', 'wXyZ')`,
  );
  const [add, , ada, bo] = renderToStaticMarkup(await People())
    .split(/<table|<tr/)
    .filter((_, index) => index !== 1);

  expect(add).toMatch(/<input[^>]*name="name"/);
  expect(add).toMatch(/<input[^>]*name="email"/);
  expect(add).toContain('value="viewer"');
  expect(add).toContain("Add</button>");
  for (const [row, name, level] of [
    [ada, "Ada", "admin"],
    [bo, "Bo", "agent"],
  ]) {
    expect(row).toContain(`>${name}</td>`);
    expect(row).toContain(`value="${level}"`);
    expect(row).toContain(
      `aria-label="Remove ${name.toLowerCase()}@example.com"`,
    );
  }
  expect(ada).toContain("…wXyZ");
  expect(ada).toContain(
    'aria-label="Revoke the GitHub token of ada@example.com"',
  );
  expect(bo).not.toContain("Revoke");
});
