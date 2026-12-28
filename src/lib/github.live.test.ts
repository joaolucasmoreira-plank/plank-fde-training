// Measures GitHub's MCP server and checks what docs/integrations.md says about
// it, with GITHUB_MCP_TOKEN from .env.local: run with `pnpm test:live`. It only
// reads, and is skipped without a token or a `ticketRepository`. Among the 100
// tickets that changed longest ago, it needs 2 that last changed at different
// times, one with no label, and the later one edited since it was created.
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { describe, expect, it } from "vitest";

import { config } from "./config";
import { withGitHub } from "./github";
import { withConnection } from "./mcp";
import { issuePages, ticketSource } from "./tickets";

const source = ticketSource() ?? "";
const [owner, repo] = source.split("/");
const runs = 10;

type Dates = { created_at: string; updated_at: string };

/** The tools the server offers on a connection with these headers. */
const toolsWith = (headers: Record<string, string>) =>
  withConnection(
    new StreamableHTTPClientTransport(
      new URL("https://api.githubcopilot.com/mcp/"),
      {
        requestInit: {
          headers: {
            Authorization: `Bearer ${config.githubMcpToken}`,
            ...headers,
          },
        },
      },
    ),
    async ({ tools }) => tools,
  );

const summary = (times: number[]) => {
  const sorted = times.toSorted((a, b) => a - b);
  const middle = (sorted[runs / 2 - 1] + sorted[runs / 2]) / 2;
  return `median ${Math.round(middle)} ms of ${runs} runs, ${Math.round(sorted[runs - 1])} ms at most`;
};

describe.skipIf(!source)("GitHub's MCP server", () => {
  it("narrows its tools by header, and the sync's connection has none that writes", async () => {
    const issues = { "X-MCP-Toolsets": "issues" };
    const [all, narrowed, reading] = await Promise.all([
      toolsWith({}),
      toolsWith(issues),
      withGitHub(async ({ tools }) => tools),
    ]);
    const writes = (tools: typeof all) =>
      tools.filter((tool) => !tool.annotations?.readOnlyHint).length;

    console.log(`Tools with no headers: ${all.length}`);
    console.log(
      `Tools with the issues header: ${narrowed.length}, ${writes(narrowed)} of them write`,
    );
    console.log(`Tools the sync connects with: ${reading.length}`);
    expect(all.length).toBeGreaterThan(narrowed.length);
    expect(writes(reading)).toBe(0);
  });

  it(`connects and reads a page of tickets, ${runs} times`, async () => {
    const connecting: number[] = [];
    const reading: number[] = [];
    let count = 0;
    // One after another, so a run doesn't slow the next.
    for (let run = 0; run < runs; run++) {
      const start = performance.now();
      await withGitHub(async ({ call }) => {
        const connected = performance.now();
        const { value: tickets } = await issuePages(call, source).next();
        reading.push(performance.now() - connected);
        connecting.push(connected - start);
        count = tickets?.length ?? 0;
      });
    }

    console.log(`Connect and list the tools: ${summary(connecting)}`);
    console.log(`Read a page of ${count} tickets: ${summary(reading)}`);
    expect(count).toBeGreaterThan(0);
  });

  it("lists what changed since a date, and continues from a page's cursor", async () => {
    await withGitHub(async ({ call }) => {
      const page = async (args: Record<string, unknown>) =>
        JSON.parse(
          await call("list_issues", {
            owner,
            repo,
            orderBy: "UPDATED_AT",
            direction: "ASC",
            ...args,
          }),
        );
      const { issues } = await page({ perPage: 100 });
      expect(JSON.stringify(issues)).not.toContain('"labels":[]');
      expect(issues.some((issue: object) => !("labels" in issue))).toBe(true);
      expect(issues[0]).not.toHaveProperty("html_url");

      const first = await page({ perPage: 1 });
      const after = first.pageInfo.endCursor;
      const second = await page({ perPage: 1, after });
      expect(second.issues[0].number).toBe(issues[1].number);
      expect(Buffer.from(after, "base64").toString()).toContain(
        issues[0].updated_at,
      );

      // Created before the date and edited at it, so only the edit counts.
      const edited = issues.find(
        (issue: Dates, index: number) =>
          issue.created_at < issue.updated_at &&
          issue.updated_at > issues[index - 1]?.updated_at,
      );
      const since = await page({ perPage: 1, since: edited.updated_at });
      expect(since.issues[0].number).toBe(edited.number);
    });
  });

  it("refuses a bad token on connecting, and a missing repository on the call", async () => {
    await expect(
      toolsWith({ Authorization: "Bearer github_pat_wrong" }),
    ).rejects.toThrow(/unauthorized/i);
    await withGitHub(async ({ call }) => {
      const missing = issuePages(call, `${owner}/no-such-repository`).next();
      const error = await missing.catch(String);
      console.log(`A missing repository: ${error}`);
      expect(error).toMatch(/resolve to a Repository/i);
    });
  });
});
