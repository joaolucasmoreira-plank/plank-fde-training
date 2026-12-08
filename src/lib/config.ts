import "server-only";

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

// Both PostHog values are optional: unset, analytics is a no-op. The project
// token is public (the browser reads the same variable in
// src/instrumentation-client.ts); the host defaults to PostHog US Cloud.
function readPosthogProjectToken(): string | undefined {
  const value = process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN?.trim();
  return value ? value : undefined;
}

function readPosthogHost(): string {
  const value = process.env.NEXT_PUBLIC_POSTHOG_HOST?.trim();
  return value ? value : "https://us.i.posthog.com";
}

export const config = {
  name: "WorkBot",
  environment: readEnvironment(),
  // The first 7 characters of the deployed commit, or "local".
  commit: readCommit(),
  databaseUrl: readDatabaseUrl(),
  posthogProjectToken: readPosthogProjectToken(),
  posthogHost: readPosthogHost(),
} as const;

export type Config = typeof config;
