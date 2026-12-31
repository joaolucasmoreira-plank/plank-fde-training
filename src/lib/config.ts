import "server-only";

// A relative path with its extension: cli/chat.ts runs this file in Node.
import { emailListed } from "./email-list.ts";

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
  // Neon's pooled address refuses the role and the customer that
  // src/lib/db.ts starts each connection with. Its direct one is the same name
  // without `-pooler`.
  return value.replace(
    /@(ep-[a-z0-9-]+)-pooler(\.[a-z0-9.-]+\.neon\.tech(?:[:/?]|$))/,
    "@$1$2",
  );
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

// VOYAGE_API_KEY lets src/lib/embeddings.ts embed the knowledge base with
// Voyage AI's voyage-3.5, so search finds chunks by meaning. Unset, the index
// has no embeddings and search matches words only. Its format isn't checked.
function readVoyageApiKey(): string | undefined {
  const value = process.env.VOYAGE_API_KEY;
  if (value === undefined || value === "") return undefined;
  return value;
}

// COHERE_API_KEY lets src/lib/transcribe.ts turn the voice line's recordings
// into text with Cohere Transcribe. Unset, the voice line takes typed words
// only. Its format isn't checked: Cohere's keys have none.
function readCohereApiKey(): string | undefined {
  const value = process.env.COHERE_API_KEY;
  if (value === undefined || value === "") return undefined;
  return value;
}

// GITHUB_MCP_TOKEN lets src/lib/github.ts read the customer's tickets. Unset,
// GitHub is off. Only a fine-grained token is taken: a classic one (ghp_)
// can't be limited to one repository.
function readGitHubMcpToken(): string | undefined {
  const value = process.env.GITHUB_MCP_TOKEN;
  if (value === undefined || value === "") return undefined;
  if (!/^github_pat_\w+$/.test(value)) {
    // Never echo the value: it's a secret.
    throw new Error(
      "Invalid GITHUB_MCP_TOKEN. Expected a fine-grained personal access token, starting with github_pat_.",
    );
  }
  return value;
}

// GITHUB_WEBHOOK_SECRET signs what GitHub sends to /api/github-webhook. Unset,
// the route answers 503 and the tickets wait for the hourly pull. A short one
// could be guessed, and whoever has it can write tickets.
function readGitHubWebhookSecret(): string | undefined {
  const value = process.env.GITHUB_WEBHOOK_SECRET;
  if (value === undefined || value === "") return undefined;
  if (value.length < 32) {
    // Never echo the value: it's a secret.
    throw new Error(
      "Invalid GITHUB_WEBHOOK_SECRET. Expected 32 characters or more.",
    );
  }
  return value;
}

// INNGEST_EVENT_KEY and INNGEST_SIGNING_KEY connect src/inngest/client.ts to
// Inngest Cloud on Vercel. Off Vercel the client runs against the local dev
// server (`pnpm inngest`), which needs neither. A signing key that doesn't
// start with "signkey-" is a pasting mistake, so it fails here.
function readInngest(): { eventKey?: string; signingKey?: string } {
  const eventKey = process.env.INNGEST_EVENT_KEY || undefined;
  const signingKey = process.env.INNGEST_SIGNING_KEY || undefined;
  if (signingKey !== undefined && !signingKey.startsWith("signkey-")) {
    throw new Error(
      'Invalid INNGEST_SIGNING_KEY. Expected a key that starts with "signkey-".',
    );
  }
  return { eventKey, signingKey };
}

/** The default chat budget, in estimated tokens; see src/lib/context.ts. */
export const defaultChatContextBudget = 24_000;

/** The smallest budget CHAT_CONTEXT_BUDGET takes. */
export const minChatContextBudget = 1_000;

// CHAT_CONTEXT_BUDGET is how many estimated tokens of history the web chat
// sends with each reply; past it, src/lib/context.ts drops the middle and
// sums it up. Unset, it's 24,000. A value that isn't a whole number of at
// least 1,000 stops the app at startup.
function readChatContextBudget(): number {
  const value = process.env.CHAT_CONTEXT_BUDGET;
  if (value === undefined || value === "") return defaultChatContextBudget;
  const budget = /^\d+$/.test(value) ? Number(value) : NaN;
  if (!Number.isSafeInteger(budget) || budget < minChatContextBudget) {
    throw new Error(
      `Invalid CHAT_CONTEXT_BUDGET "${value}". Expected a whole number of tokens, at least ${minChatContextBudget}.`,
    );
  }
  return budget;
}

// ALERT_DAILY_DOLLARS is how much the model calls of 24 hours may cost before
// src/inngest/watch.ts alerts the customer's alert team. Unset, it's $5. A value
// that isn't a positive number stops the app at startup.
function readAlertDailyDollars(): number {
  const value = process.env.ALERT_DAILY_DOLLARS;
  if (value === undefined || value === "") return 5;
  const dollars = /^\d+(\.\d+)?$/.test(value) ? Number(value) : 0;
  if (dollars <= 0) {
    throw new Error(
      `Invalid ALERT_DAILY_DOLLARS "${value}". Expected a positive number of dollars, such as 5 or 2.50.`,
    );
  }
  return dollars;
}

/** Neon Auth, which signs people in: its URL and the cookie signing secret. */
export type NeonAuth = { baseUrl: string; cookieSecret: string };

// NEON_AUTH_BASE_URL is the Auth URL of the Neon branch the app uses, and
// NEON_AUTH_COOKIE_SECRET (32 characters or more) signs the session cookies.
// Set both, or neither: unset, nobody can sign in, and every page, action and
// route that needs a signed-in user stays closed.
function readNeonAuth(): NeonAuth | undefined {
  const baseUrl = process.env.NEON_AUTH_BASE_URL || undefined;
  const cookieSecret = process.env.NEON_AUTH_COOKIE_SECRET || undefined;
  if (baseUrl === undefined && cookieSecret === undefined) return undefined;
  if (baseUrl === undefined || cookieSecret === undefined) {
    throw new Error(
      "Set both NEON_AUTH_BASE_URL and NEON_AUTH_COOKIE_SECRET, or neither.",
    );
  }
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new Error("Invalid NEON_AUTH_BASE_URL. Expected an https URL.");
  }
  if (url.protocol !== "https:") {
    throw new Error("Invalid NEON_AUTH_BASE_URL. Expected an https URL.");
  }
  if (cookieSecret.length < 32) {
    // Never echo the value: it's a secret.
    throw new Error(
      "Invalid NEON_AUTH_COOKIE_SECRET. Expected 32 characters or more.",
    );
  }
  return { baseUrl, cookieSecret };
}

/**
 * Comma-separated entries, each an email (ana@example.com) or, when
 * `domains` is true, a whole domain (@example.com), lowercased. Unset, the
 * list is empty.
 */
function readEmailList(name: string, domains: boolean): readonly string[] {
  const value = process.env[name];
  if (value === undefined || value.trim() === "") return [];
  const entries = value.split(",").map((entry) => entry.trim().toLowerCase());
  // A trailing or doubled comma leaves an empty entry: skip it.
  return entries.filter(Boolean).map((item) => {
    if (!/^[^@\s,]*@[^@\s,]+\.[^@\s,]+$/.test(item)) {
      throw new Error(
        domains
          ? `Invalid ${name} entry "${item}". Expected an email (ana@example.com) or a domain (@example.com).`
          : `Invalid ${name} entry "${item}". Expected emails only (ana@example.com).`,
      );
    }
    if (!domains && item.startsWith("@")) {
      // WorkBot writes to each admin, and there is no one to write to at a domain.
      throw new Error(
        `Invalid ${name} entry "${item}". Expected emails only (ana@example.com), not a domain.`,
      );
    }
    return item;
  });
}

/** The admins the allowed list doesn't cover: they'd get notices and couldn't sign in. */
function checkAdminsAllowed(
  allowed: readonly string[],
  admins: readonly string[],
): readonly string[] {
  const missing = admins.filter((admin) => !emailListed(admin, allowed));
  if (missing.length > 0) {
    throw new Error(
      `ADMIN_EMAILS names ${missing.join(", ")}, which AUTH_ALLOWED_EMAILS doesn't cover. An admin must be allowed to sign in: add them to AUTH_ALLOWED_EMAILS or remove them from ADMIN_EMAILS.`,
    );
  }
  return admins;
}

function readCustomer(): string {
  const value = process.env.CUSTOMER || "fieldstone-supply";
  // It becomes a file's name, and the end of a constraint's in
  // src/lib/schema.ts, which Postgres would cut to 63 characters.
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(value) || value.length > 43) {
    throw new Error(
      `Invalid CUSTOMER "${value}". Expected a name like harbor-dental, of at most 43 characters, a file in content/customers.`,
    );
  }
  return value;
}

const allowedEmails = readEmailList("AUTH_ALLOWED_EMAILS", true);

export const config = {
  // The customer to serve, a file in content/customers. next.config.ts writes
  // the build's into the code, so a build serves one customer.
  customer: readCustomer(),
  environment: readEnvironment(),
  // The first 7 characters of the deployed commit, or "local".
  commit: readCommit(),
  databaseUrl: readDatabaseUrl(),
  posthog: readPostHog(),
  anthropicApiKey: readAnthropicApiKey(),
  // For the tasks src/lib/routing.ts sends to Google, which checks it.
  geminiApiKey: process.env.GEMINI_API_KEY || undefined,
  braveSearchApiKey: readBraveSearchApiKey(),
  voyageApiKey: readVoyageApiKey(),
  cohereApiKey: readCohereApiKey(),
  githubMcpToken: readGitHubMcpToken(),
  githubWebhookSecret: readGitHubWebhookSecret(),
  inngest: readInngest(),
  // ROUTES as it is: src/lib/settings.ts, which knows the tasks, checks it.
  routes: process.env.ROUTES ?? "",
  // OUTAGE too: the providers and models that fail on purpose, as a rehearsal.
  outage: process.env.OUTAGE ?? "",
  chatContextBudget: readChatContextBudget(),
  alertDailyDollars: readAlertDailyDollars(),
  neonAuth: readNeonAuth(),
  // Who may sign in (AUTH_ALLOWED_EMAILS) and who is an admin (ADMIN_EMAILS).
  // An admin must be allowed to sign in too.
  allowedEmails,
  adminEmails: checkAdminsAllowed(
    allowedEmails,
    readEmailList("ADMIN_EMAILS", false),
  ),
} as const;

export type Config = typeof config;
