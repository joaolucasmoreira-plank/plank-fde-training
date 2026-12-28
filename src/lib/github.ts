// GitHub's MCP server, where the customer's tickets are issues: see
// docs/integrations.md.

import "server-only";

import { StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import { config } from "./config.ts";
import { type Connection, withConnection } from "./mcp.ts";

const server = new URL("https://api.githubcopilot.com/mcp/");

/**
 * Runs `fn` on a connection that has only GitHub's issue tools that read, or,
 * with `write`, the 4 that src/lib/ticket-tools.ts writes with. Throws without
 * a token.
 */
export async function withGitHub<T>(
  fn: (connection: Connection) => Promise<T>,
  { write = false } = {},
): Promise<T> {
  if (config.githubMcpToken === undefined) {
    throw new Error("GitHub is off. Set GITHUB_MCP_TOKEN to connect to it.");
  }
  const headers = {
    Authorization: `Bearer ${config.githubMcpToken}`,
    ...(write
      ? {
          "X-MCP-Tools": "issue_write,add_issue_comment,list_issues,issue_read",
        }
      : { "X-MCP-Toolsets": "issues", "X-MCP-Readonly": "true" }),
  };
  return withConnection(
    new StreamableHTTPClientTransport(server, { requestInit: { headers } }),
    fn,
  );
}
