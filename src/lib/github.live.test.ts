// Reads the sample tickets from GitHub's MCP server with GITHUB_MCP_TOKEN from
// .env.local, and is skipped without it: run with `pnpm test:live`.
import { expect, it } from "vitest";

import { config } from "./config";
import { withGitHub } from "./github";
import { issuePages } from "./tickets";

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

      const { value: tickets } = await issuePages(
        call,
        "joaolucasmoreira-plank/workbot-tickets",
      ).next();
      expect(tickets).not.toHaveLength(0);
      console.log(`Read ${tickets?.length} issues in ${lap()}`);
    });
  },
);
