import "server-only";

// A relative path with its extension: cli/chat.ts runs this file in Node.
import { anthropicModels } from "./models.ts";

// The only module that reads process.env. Everything else imports `config`.
// Vercel sets these variables on every deployment; on your machine they're
// unset, so each value has a local fallback.

const environments = ["development", "preview", "production"] as const;

export type Environment = (typeof environments)[number];

function readEnvironment(): Environment {
  const value = process.env.VERCEL_ENV;
  if (value === undefined || value === "") return "development";
  if ((environments as readonly string[]).includes(value)) {
    return value as Environment;
  }
  throw new Error(
    `Invalid VERCEL_ENV "${value}". Expected one of: ${environments.join(", ")}.`,
  );
}

function readCommit(): string {
  const value = process.env.VERCEL_GIT_COMMIT_SHA;
  if (value === undefined || value === "") return "local";
  if (!/^[0-9a-f]{40}$/i.test(value)) {
    throw new Error(
      `Invalid VERCEL_GIT_COMMIT_SHA "${value}". Expected a 40-character hexadecimal Git commit SHA.`,
    );
  }
  return value.slice(0, 7);
}

// postgres:// or postgresql:// connects to a Postgres server. memory:// keeps
// an embedded database in memory (tests). Unset, an embedded database lives in
// .data/pg on this machine. Lowercase only: src/lib/db.ts picks the driver
// by these exact prefixes.
export const databaseUrlPrefixes = [
  "postgres://",
  "postgresql://",
  "memory://",
] as const;

function readDatabaseUrl(): string | undefined {
  const value = process.env.DATABASE_URL;
  if (value === undefined || value === "") return undefined;
  if (!databaseUrlPrefixes.some((prefix) => value.startsWith(prefix))) {
    // Never echo the value: it may hold a password.
    throw new Error(
      `Invalid DATABASE_URL. Expected a URL starting with ${databaseUrlPrefixes.join(", ")}.`,
    );
  }
  return value;
}

/** Where analytics events go: a PostHog project, by its key and host. */
export type PostHog = { key: string; host: string };

// POSTHOG_KEY is a PostHog project API key (phc_...), which can only send
// events, so it is safe in a server's environment. Unset, analytics sends
// nothing. POSTHOG_HOST picks the region: the US one unless it's set.
function readPostHog(): PostHog | undefined {
  const key = process.env.POSTHOG_KEY;
  if (key === undefined || key === "") return undefined;
  if (!/^phc_\w+$/.test(key)) {
    // Never echo the value: a personal API key (phx_) is a secret.
    throw new Error(
      "Invalid POSTHOG_KEY. Expected a PostHog project API key, starting with phc_.",
    );
  }

  const host = process.env.POSTHOG_HOST || "https://us.i.posthog.com";
  let url: URL;
  try {
    url = new URL(host);
  } catch {
    throw new Error(`Invalid POSTHOG_HOST "${host}". Expected a URL.`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error(`Invalid POSTHOG_HOST "${host}". Expected an http(s) URL.`);
  }
  return { key, host: url.origin };
}

// ANTHROPIC_API_KEY lets src/lib/providers.ts call Claude. Unset, the app
// still runs, and only a call to the model fails. Its format is checked there,
// when a call uses it, so a malformed key can't break the pages that never do.
function readAnthropicApiKey(): string | undefined {
  const value = process.env.ANTHROPIC_API_KEY;
  if (value === undefined || value === "") return undefined;
  return value;
}

// BRAVE_SEARCH_API_KEY lets the web_search tool call Brave Search. Unset, the
// tool isn't registered. Its format isn't checked: Brave's keys have none.
function readBraveSearchApiKey(): string | undefined {
  const value = process.env.BRAVE_SEARCH_API_KEY;
  if (value === undefined || value === "") return undefined;
  return value;
}

export type ChatModel = (typeof anthropicModels)[number]["id"];

// CHAT_MODEL picks the Claude model the web chat (/api/chat) runs. Unset, it
// runs the first in the list, the terminal's default too. Any id not in the
// list stops the app at startup, rather than failing every chat.
function readChatModel(): ChatModel {
  const value = process.env.CHAT_MODEL;
  if (value === undefined || value === "") return anthropicModels[0].id;
  const model = anthropicModels.find(({ id }) => id === value);
  if (model === undefined) {
    throw new Error(
      `Invalid CHAT_MODEL "${value}". Expected one of: ${anthropicModels.map(({ id }) => id).join(", ")}.`,
    );
  }
  return model.id;
}

export const config = {
  name: "WorkBot",
  environment: readEnvironment(),
  // The first 7 characters of the deployed commit, or "local".
  commit: readCommit(),
  databaseUrl: readDatabaseUrl(),
  posthog: readPostHog(),
  anthropicApiKey: readAnthropicApiKey(),
  braveSearchApiKey: readBraveSearchApiKey(),
  chatModel: readChatModel(),
} as const;

export type Config = typeof config;
