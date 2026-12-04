import "server-only";

// The only module that reads process.env. Everything else imports `config`.

const environments = ["development", "preview", "production"] as const;

export type Environment = (typeof environments)[number];

function readEnvironment(): Environment {
  // Vercel sets VERCEL_ENV on every deployment; anywhere else is local development.
  const value = process.env.VERCEL_ENV;
  if (value === undefined) return "development";
  if ((environments as readonly string[]).includes(value)) {
    return value as Environment;
  }
  throw new Error(
    `Invalid VERCEL_ENV "${value}". Expected one of: ${environments.join(", ")}.`,
  );
}

// Optional values are null when unset (for example, in local development).
// When set, a value must match `format`, so the app never shows a malformed one.
function readOptional(
  name: string,
  format?: { pattern: RegExp; description: string },
): string | null {
  const value = process.env[name];
  if (value === undefined || value === "") return null;
  if (format && !format.pattern.test(value)) {
    throw new Error(
      `Invalid ${name} "${value}". Expected ${format.description}.`,
    );
  }
  return value;
}

const hostname = {
  pattern: /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i,
  description: "a hostname without a scheme, such as app.vercel.app",
};

const commitSha = {
  pattern: /^[0-9a-f]{40}$/i,
  description: "a 40-character hexadecimal Git commit SHA",
};

export const config = {
  name: "WorkBot",
  environment: readEnvironment(),
  // Set by Vercel on every deployment.
  deployment: {
    url: readOptional("VERCEL_URL", hostname),
    branch: readOptional("VERCEL_GIT_COMMIT_REF"),
    commitSha: readOptional("VERCEL_GIT_COMMIT_SHA", commitSha),
    commitMessage: readOptional("VERCEL_GIT_COMMIT_MESSAGE"),
  },
} as const;

export type Config = typeof config;
