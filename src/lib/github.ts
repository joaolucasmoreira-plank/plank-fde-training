// GitHub's MCP server, where the customer's tickets are issues: see
// docs/integrations.md.

import "server-only";

import { StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import { config } from "@/lib/config";
import { type Connection, withConnection } from "@/lib/mcp";

const server = new URL("https://api.githubcopilot.com/mcp/");

/** Runs `fn` on a connection that has only GitHub's issue tools that read. Throws without a token. */
export async function withGitHub<T>(
  fn: (connection: Connection) => Promise<T>,
): Promise<T> {
  if (config.githubMcpToken === undefined) {
    throw new Error("GitHub is off. Set GITHUB_MCP_TOKEN to connect to it.");
  }
  const headers = {
    Authorization: `Bearer ${config.githubMcpToken}`,
    "X-MCP-Toolsets": "issues",
    "X-MCP-Readonly": "true",
  };
  return withConnection(
    new StreamableHTTPClientTransport(server, { requestInit: { headers } }),
    fn,
  );
}
