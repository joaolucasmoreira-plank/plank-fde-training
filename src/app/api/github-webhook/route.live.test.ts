// Copies the real repository, then sends the webhook a signed copy of one of
// its issues, and reconciles, with GITHUB_MCP_TOKEN from .env.local: run with
// `pnpm test:live`. It only reads GitHub, and is skipped without a token or a
// `ticketRepository`.
import { createHmac } from "node:crypto";

import { expect, it, vi } from "vitest";

import { query } from "@/lib/db";
import {
  freshness,
  listTickets,
  reconcile,
  syncTickets,
  ticketSource,
} from "@/lib/tickets";

import { POST } from "./route";

const secret = vi.hoisted(() => "a-live-test-secret-of-32-characters");
vi.mock("@/lib/config", async (importOriginal) => {
  const { config } = await importOriginal<typeof import("@/lib/config")>();
  return { config: { ...config, githubWebhookSecret: secret } };
});

it.skipIf(!ticketSource())(
  "a signed copy of a real issue replaces its row, and reconciliation reads the repository",
  { timeout: 60_000 },
  async () => {
    const pulled = await syncTickets();
    const [{ id, original }] = await query<{ id: string; original: object }>(
      "select id, original from shared_tickets order by updated_at desc limit 1",
    );
    const title = "Edited by the live test";
    const body = JSON.stringify({
      action: "edited",
      issue: { ...original, title, updated_at: new Date().toISOString() },
      repository: { full_name: ticketSource() },
    });

    const response = await POST(
      new Request("http://localhost/api/github-webhook", {
        method: "POST",
        headers: {
          "X-GitHub-Event": "issues",
          "X-Hub-Signature-256": `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`,
        },
        body,
      }),
    );

    expect(response.status).toBe(200);
    expect((await listTickets())[0]).toMatchObject({ id, title });

    // As if an issue had been deleted, and another had changed, unseen.
    await query(
      `insert into shared_tickets (id, source, title, body, state, link, updated_at)
       values ('github#999999', 'github', 'Gone', '', 'open', 'https://example.com', now())`,
    );
    await query(
      "update shared_tickets set title = 'Old', updated_at = '2020-01-01' where id = $1",
      [id],
    );
    const done = await reconcile();

    console.log(`Pulled ${pulled}, and reconciled:`, done);
    // Another live test may file a ticket meanwhile.
    expect(done!.read).toBeGreaterThanOrEqual(pulled!);
    expect(done!.gone).toBe(1);
    expect((await listTickets()).map(({ title }) => title)).not.toContain(
      "Old",
    );
    expect(await freshness()).toMatchObject({ gone: 1, webhook: 0 });
    expect(
      await query(
        "select event from ticket_log where ticket = $1 order by id",
        [id],
      ),
    ).toEqual([{ event: "saved" }, { event: "missed" }]);
  },
);
