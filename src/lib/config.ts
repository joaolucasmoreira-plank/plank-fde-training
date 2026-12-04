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

export const config = {
  name: "WorkBot",
  environment: readEnvironment(),
} as const;

export type Config = typeof config;
