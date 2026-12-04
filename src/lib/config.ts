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
function readOptional(name: string): string | null {
  const value = process.env[name];
  return value === undefined || value === "" ? null : value;
}

export const config = {
  name: "WorkBot",
  environment: readEnvironment(),
  // Set by Vercel on every deployment.
  deployment: {
    url: readOptional("VERCEL_URL"),
    branch: readOptional("VERCEL_GIT_COMMIT_REF"),
    commitSha: readOptional("VERCEL_GIT_COMMIT_SHA"),
    commitMessage: readOptional("VERCEL_GIT_COMMIT_MESSAGE"),
  },
} as const;

export type Config = typeof config;
