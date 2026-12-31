// Files, repeats, comments on and closes a real ticket through GitHub's MCP
// server, with GITHUB_MCP_TOKEN from .env.local, and is skipped without it or a
// `ticketRepository`: run with `pnpm test:live`. Each run leaves one closed ticket.
import { expect, it } from "vitest";

import { query } from "./db";
import { withGitHub } from "./github";
import { ticketTools } from "./ticket-tools";
import { ticketSource } from "./tickets";

it.skipIf(!ticketSource())(
  "files a ticket once, comments once, and finds both on GitHub after a lost answer",
  { timeout: 60_000 },
  async () => {
    const tools = ticketTools(async () => true);
    const run = (name: string, input: Record<string, unknown>) =>
      tools.find((tool) => tool.name === name)!.run(input, { level: "admin" });
    const key = `live-test-${Date.now()}`;
    const [owner, repo] = ticketSource()!.split("/");
    const ticket = { key, title: "Live test, closed at once", body: "A test." };

    const filed = await run("file_ticket", ticket);
    console.log(filed);
    const number = Number(/#(\d+)/.exec(filed)?.[1]);
    expect(filed).toBe(
      `Done: filed ticket #${number}, https://github.com/${owner}/${repo}/issues/${number}`,
    );

    try {
      expect(await run("file_ticket", ticket)).toContain(
        `had already filed ticket #${number}`,
      );
      const comment = { key, ticket: number, body: "A test comment." };
      const commented = await run("comment_on_ticket", comment);
      console.log(commented);
      expect(commented).toContain(
        `Done: commented on ticket #${number}, https://github.com/${owner}/${repo}/issues/${number}#issuecomment-`,
      );

      // As if both answers were lost: WorkBot looks on GitHub for them.
      await query(
        "update filings set link = null, claimed_at = null where key = $1",
        [key],
      );
      expect(await run("file_ticket", ticket)).toContain(
        `had already filed ticket #${number}`,
      );
      expect(await run("comment_on_ticket", comment)).toContain(
        commented.split(" ").at(-1),
      );
    } finally {
      await withGitHub(
        ({ tools, call }) => {
          console.log(tools.map(({ name }) => name).join(", "));
          return call("issue_write", {
            method: "update",
            owner,
            repo,
            issue_number: number,
            state: "closed",
            state_reason: "not_planned",
          });
        },
        { write: true },
      );
    }
  },
);
