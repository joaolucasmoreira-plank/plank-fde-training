// GitHub's MCP server, where the customer's tickets are issues: see
// docs/integrations.md.

import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";

import { StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import { config } from "./config.ts";
import { type Connection, withConnection } from "./mcp.ts";

const server = new URL("https://api.githubcopilot.com/mcp/");

/**
 * Whether GitHub signed this body: `signature` is its `X-Hub-Signature-256`
 * header, an HMAC of the bytes as they were sent. Compared in constant time,
 * so the answer's timing gives nothing away.
 */
export function signedByGitHub(
  body: Buffer,
  signature: string | null,
  secret: string,
): boolean {
  const digest = createHmac("sha256", secret).update(body).digest("hex");
  const expected = Buffer.from(`sha256=${digest}`);
  const given = Buffer.from(signature ?? "");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/**
 * Runs `fn` on a connection that has only GitHub's issue tools that read, or,
 * with `write`, the 4 that src/lib/ticket-tools.ts writes with. It connects with
 * `token`, or the app's when none is given, and throws without either.
 */
export async function withGitHub<T>(
  fn: (connection: Connection) => Promise<T>,
  {
    write = false,
    token = config.githubMcpToken,
  }: { write?: boolean; token?: string } = {},
): Promise<T> {
  if (token === undefined) {
    throw new Error("GitHub is off. Set GITHUB_MCP_TOKEN to connect to it.");
  }
  const headers = {
    Authorization: `Bearer ${token}`,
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
