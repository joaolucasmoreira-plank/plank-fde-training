// Reads the sample tickets from GitHub's MCP server with GITHUB_MCP_TOKEN from
// .env.local, and is skipped without it: run with `pnpm test:live`.
import { expect, it } from "vitest";
import { z } from "zod";

import { config } from "./config";
import { withGitHub } from "./github";

const pageSchema = z.object({
  issues: z.array(z.object({ number: z.number(), title: z.string() })).min(1),
});

it.skipIf(!config.githubMcpToken)(
  "reads a page of issues, with no tool that writes",
  async () => {
    let last = performance.now();
    const lap = () => {
      const now = performance.now();
      const ms = Math.round(now - last);
      last = now;
      return `${ms} ms`;
    };

    await withGitHub(async ({ tools, call }) => {
      console.log(`Connected and listed ${tools.length} tools in ${lap()}`);
      expect(tools.map(({ name }) => name)).toContain("list_issues");
      const writes = tools.filter((tool) => !tool.annotations?.readOnlyHint);
      expect(writes.map(({ name }) => name)).toEqual([]);

      const page = await call("list_issues", {
        owner: "joaolucasmoreira-plank",
        repo: "workbot-tickets",
        perPage: 100,
      });
      const { issues } = pageSchema.parse(JSON.parse(page));
      console.log(`Read ${issues.length} issues in ${lap()}`);
    });
  },
);
