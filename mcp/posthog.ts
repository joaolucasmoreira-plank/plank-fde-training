// The WorkBot PostHog MCP server, served on stdio for Claude Code
// (.mcp.json). Node runs this file directly, outside Next.js, so it reads its
// own environment instead of src/lib/config.ts:
//
//   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON mcp/posthog.ts
//
// It needs, from the environment or from .env.local:
// - POSTHOG_PROJECT_ID, the project's number (in PostHog's URLs, /project/<id>);
// - POSTHOG_PERSONAL_KEY, a personal API key (phx_...) with the scopes
//   query:read and event_definition:read. It is not POSTHOG_KEY, the
//   project key the app sends events with, which can't read them.
// POSTHOG_HOST, the app's ingestion host, also picks the API's region: the
// US one unless it's set.

import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";

import { apiHost, posthogServer } from "../src/mcp/posthog.ts";

// stdout carries the protocol, so messages go to stderr. Never print the key.
function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

try {
  // Variables already set in the environment win over the file.
  process.loadEnvFile(new URL("../.env.local", import.meta.url));
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
}

const projectId = process.env.POSTHOG_PROJECT_ID;
const key = process.env.POSTHOG_PERSONAL_KEY;
if (!projectId || !/^\d+$/.test(projectId)) {
  fail(
    "The PostHog MCP server needs POSTHOG_PROJECT_ID set to the project's number, in the environment or in .env.local.",
  );
}
if (!key?.startsWith("phx_")) {
  fail(
    "The PostHog MCP server needs POSTHOG_PERSONAL_KEY set to a personal API key (phx_...) with the scopes query:read and event_definition:read, in the environment or in .env.local.",
  );
}

let host: string;
try {
  host = apiHost(process.env.POSTHOG_HOST || undefined);
} catch {
  fail("POSTHOG_HOST must be a URL, such as https://us.i.posthog.com.");
}

await posthogServer({ host, projectId, key }).connect(
  new StdioServerTransport(),
);
