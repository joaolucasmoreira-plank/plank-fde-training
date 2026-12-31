import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";

import { Connections } from "@/components/connections";
import { customer } from "@/lib/customer";
import { query } from "@/lib/db";
import type { Level } from "@/lib/levels";
import { asOwner } from "@/lib/test-database";

vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("@/lib/github-token-actions", () => ({
  connectGitHub: async () => ({}),
  disconnectGitHub: async () => {},
}));
const user = vi.hoisted(() => ({
  email: "Ana@example.com",
  level: "admin" as Level,
}));
vi.mock("@/lib/auth", () => ({ requireUser: async () => user }));
const key = vi.hoisted(() => ({ value: {} as object | undefined }));
vi.mock("@/lib/config", async (importOriginal) => {
  const { config } = await importOriginal<typeof import("@/lib/config")>();
  return {
    config: {
      ...config,
      get secretsKey() {
        return key.value;
      },
    },
  };
});
vi.mock("@/lib/customer", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/customer")>();
  return { ...actual, customer: { ...actual.customer } };
});

const markup = async () => renderToStaticMarkup(await Connections());

beforeEach(async () => {
  await asOwner("truncate github_tokens");
  user.level = "admin";
  key.value = {};
  customer.ticketRepository = "acme/tickets";
});

it("asks an admin for a token, in a password box", async () => {
  const shown = await markup();
  expect(shown).toMatch(
    /<input[^>]*type="password"[^>]*name="token"|<input[^>]*name="token"[^>]*type="password"/,
  );
  expect(shown).toContain("Connect</button>");
  expect(shown).toContain("acme/tickets");
  expect(shown).not.toContain("Disconnect");
});

it("shows only a connected token's last 4 characters, to replace or disconnect", async () => {
  await query(
    `insert into github_tokens (email, sealed, key_id, last4, connected_at)
     values ('ana@example.com', 'sealed-text', 'k', 'wXyZ', '2026-12-31T12:00Z')`,
  );
  const shown = await markup();
  expect(shown).toContain("…wXyZ</span>, connected 31 Dec 2026");
  expect(shown).toContain("Replace</button>");
  expect(shown).toContain("Disconnect</button>");
  expect(shown).not.toContain("sealed-text");
});

it("shows nothing to an agent, or without a ticketing system", async () => {
  user.level = "agent";
  expect(await markup()).toBe("");
  user.level = "admin";
  customer.ticketRepository = undefined;
  expect(await markup()).toBe("");
});

it("says what's missing without SECRETS_KEY, and takes no token", async () => {
  key.value = undefined;
  const shown = await markup();
  expect(shown).toContain("until SECRETS_KEY is set");
  expect(shown).not.toContain("<input");
});
