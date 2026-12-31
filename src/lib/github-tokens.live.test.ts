// Checks tokens against GitHub's real MCP server, with GITHUB_MCP_TOKEN from
// .env.local as the one an admin connects, and is skipped without it or a
// `ticketRepository`: run with `pnpm test:live`. It only reads.
import { createSecretKey, randomBytes } from "node:crypto";

import { beforeEach, expect, it, vi } from "vitest";

import { config } from "./config";
import { customer } from "./customer";
import { connectToken, tokenOf } from "./github-tokens";
import { setPeople } from "./test-database";
import { ticketSource } from "./tickets";

vi.mock("@/lib/config", async (importOriginal) => {
  const { config } = await importOriginal<typeof import("@/lib/config")>();
  const secretsKey = createSecretKey(randomBytes(32));
  return { config: { ...config, secretsKey } };
});
vi.mock("@/lib/customer", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/customer")>();
  return { ...actual, customer: { ...actual.customer } };
});

const ana = "ana@example.com";
beforeEach(() => setPeople({ [ana]: "admin" }));

it.skipIf(!ticketSource())(
  "saves a token that reads the tickets, and says why it refuses another",
  { timeout: 60_000 },
  async () => {
    await expect(connectToken(ana, "github_pat_wrong")).rejects.toThrow(
      "GitHub refused this token.",
    );
    expect(await tokenOf(ana)).toBeUndefined();

    const token = config.githubMcpToken!;
    await connectToken(ana, token);
    expect((await tokenOf(ana)) === token).toBe(true);

    customer.ticketRepository = `${customer.ticketRepository}-missing`;
    await expect(connectToken(ana, token)).rejects.toThrow(
      "This token can't read the tickets in",
    );
  },
);
