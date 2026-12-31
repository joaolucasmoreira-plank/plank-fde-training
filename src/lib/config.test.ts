import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

async function loadConfig() {
  vi.resetModules();
  return (await import("./config")).config;
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("config.databaseUrl", () => {
  it("is undefined when DATABASE_URL is unset or empty", async () => {
    vi.stubEnv("DATABASE_URL", "");

    expect((await loadConfig()).databaseUrl).toBeUndefined();
  });

  it.each([
    "postgres://localhost/workbot",
    "postgresql://user:secret@db.example.com:5432/workbot",
    "memory://",
  ])("accepts %s", async (url) => {
    vi.stubEnv("DATABASE_URL", url);

    expect((await loadConfig()).databaseUrl).toBe(url);
  });

  it.each([
    // Neon's pooled address becomes its direct one.
    [
      "postgresql://u:p-pooler@ep-cool-fog-123-pooler.eu-1.aws.neon.tech/db?sslmode=require",
      "postgresql://u:p-pooler@ep-cool-fog-123.eu-1.aws.neon.tech/db?sslmode=require",
    ],
    [
      "postgres://u:p@ep-cool-fog-123-pooler.c-2.us-1.aws.neon.tech:5432/db",
      "postgres://u:p@ep-cool-fog-123.c-2.us-1.aws.neon.tech:5432/db",
    ],
    // Another host's name isn't ours to change.
    [
      "postgres://u:p@db-pooler.example.com/db",
      "postgres://u:p@db-pooler.example.com/db",
    ],
  ])("reads %s as %s", async (url, direct) => {
    vi.stubEnv("DATABASE_URL", url);

    expect((await loadConfig()).databaseUrl).toBe(direct);
  });

  it.each([
    "POSTGRES://localhost/workbot",
    "Postgresql://localhost/workbot",
    "mysql://localhost/workbot",
    "localhost/workbot",
    "postgres:localhost",
  ])("rejects %s", async (url) => {
    vi.stubEnv("DATABASE_URL", url);

    await expect(loadConfig()).rejects.toThrow("Invalid DATABASE_URL");
  });

  it("never puts the URL, or its password, in the error", async () => {
    vi.stubEnv("DATABASE_URL", "mysql://user:hunter2@localhost/workbot");

    await expect(loadConfig()).rejects.not.toThrow("hunter2");
  });
});

describe("config.posthog", () => {
  it("is undefined when POSTHOG_KEY is unset or empty", async () => {
    vi.stubEnv("POSTHOG_KEY", "");

    expect((await loadConfig()).posthog).toBeUndefined();
  });

  it("sends to PostHog's US region unless POSTHOG_HOST is set", async () => {
    vi.stubEnv("POSTHOG_KEY", "phc_abc123");
    vi.stubEnv("POSTHOG_HOST", "");

    expect((await loadConfig()).posthog).toEqual({
      key: "phc_abc123",
      host: "https://us.i.posthog.com",
    });
  });

  it("takes POSTHOG_HOST's origin", async () => {
    vi.stubEnv("POSTHOG_KEY", "phc_abc123");
    vi.stubEnv("POSTHOG_HOST", "https://eu.i.posthog.com/");

    expect((await loadConfig()).posthog?.host).toBe("https://eu.i.posthog.com");
  });

  it.each(["not a url", "ftp://eu.i.posthog.com"])(
    "rejects POSTHOG_HOST %s",
    async (host) => {
      vi.stubEnv("POSTHOG_KEY", "phc_abc123");
      vi.stubEnv("POSTHOG_HOST", host);

      await expect(loadConfig()).rejects.toThrow("Invalid POSTHOG_HOST");
    },
  );

  it("rejects a key that isn't a project API key, without echoing it", async () => {
    vi.stubEnv("POSTHOG_KEY", "phx_personalsecret");

    await expect(loadConfig()).rejects.toThrow("Invalid POSTHOG_KEY");
    await expect(loadConfig()).rejects.not.toThrow("personalsecret");
  });
});

describe("config.anthropicApiKey", () => {
  it("is undefined when ANTHROPIC_API_KEY is unset or empty", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "");

    expect((await loadConfig()).anthropicApiKey).toBeUndefined();
  });

  it("accepts an Anthropic API key", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-ant-api03-test");

    expect((await loadConfig()).anthropicApiKey).toBe("sk-ant-api03-test");
  });

  it("loads a malformed key as it is, so the app still runs", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", ' "sk-ant-api03-test"');

    expect((await loadConfig()).anthropicApiKey).toBe(' "sk-ant-api03-test"');
  });
});

describe("config.braveSearchApiKey", () => {
  it("is undefined when BRAVE_SEARCH_API_KEY is unset or empty", async () => {
    vi.stubEnv("BRAVE_SEARCH_API_KEY", "");

    expect((await loadConfig()).braveSearchApiKey).toBeUndefined();
  });

  it("reads the key as it is", async () => {
    vi.stubEnv("BRAVE_SEARCH_API_KEY", "BSA-test");

    expect((await loadConfig()).braveSearchApiKey).toBe("BSA-test");
  });
});

describe("config.voyageApiKey", () => {
  it("is undefined when VOYAGE_API_KEY is unset or empty", async () => {
    vi.stubEnv("VOYAGE_API_KEY", "");

    expect((await loadConfig()).voyageApiKey).toBeUndefined();
  });

  it("reads the key as it is", async () => {
    vi.stubEnv("VOYAGE_API_KEY", "pa-test");

    expect((await loadConfig()).voyageApiKey).toBe("pa-test");
  });
});

describe("config.geminiApiKey", () => {
  it("is undefined when GEMINI_API_KEY is unset or empty", async () => {
    vi.stubEnv("GEMINI_API_KEY", "");

    expect((await loadConfig()).geminiApiKey).toBeUndefined();
  });

  it("reads the key as it is", async () => {
    vi.stubEnv("GEMINI_API_KEY", "gemini-test");

    expect((await loadConfig()).geminiApiKey).toBe("gemini-test");
  });
});

describe("config.chatContextBudget", () => {
  it("is 24,000 tokens when CHAT_CONTEXT_BUDGET is unset or empty", async () => {
    vi.stubEnv("CHAT_CONTEXT_BUDGET", "");

    expect((await loadConfig()).chatContextBudget).toBe(24_000);
  });

  it("takes a whole number of tokens", async () => {
    vi.stubEnv("CHAT_CONTEXT_BUDGET", "4000");

    expect((await loadConfig()).chatContextBudget).toBe(4000);
  });

  it.each(["999", "4k", "4000.5", "-4000", " 4000", "1e5"])(
    "refuses %j, naming the setting and what it takes",
    async (value) => {
      vi.stubEnv("CHAT_CONTEXT_BUDGET", value);

      await expect(loadConfig()).rejects.toThrow(
        `Invalid CHAT_CONTEXT_BUDGET "${value}". Expected a whole number of tokens, at least 1000.`,
      );
    },
  );
});

describe("config.alertDailyDollars", () => {
  it("is $5 when ALERT_DAILY_DOLLARS is unset or empty", async () => {
    vi.stubEnv("ALERT_DAILY_DOLLARS", "");

    expect((await loadConfig()).alertDailyDollars).toBe(5);
  });

  it("takes dollars and cents", async () => {
    vi.stubEnv("ALERT_DAILY_DOLLARS", "2.50");

    expect((await loadConfig()).alertDailyDollars).toBe(2.5);
  });

  it.each(["0", "0.00", "-1", "abc", "$5", "1e3", "Infinity"])(
    "refuses %j, naming the setting and what it takes",
    async (value) => {
      vi.stubEnv("ALERT_DAILY_DOLLARS", value);

      await expect(loadConfig()).rejects.toThrow(
        `Invalid ALERT_DAILY_DOLLARS "${value}". Expected a positive number of dollars, such as 5 or 2.50.`,
      );
    },
  );
});

describe("config.neonAuth", () => {
  const url = "https://ep-example.neonauth.us-east-2.aws.neon.tech/neondb/auth";
  const secret = "s".repeat(32);

  it("is undefined when neither setting is set", async () => {
    vi.stubEnv("NEON_AUTH_BASE_URL", "");
    vi.stubEnv("NEON_AUTH_COOKIE_SECRET", "");

    expect((await loadConfig()).neonAuth).toBeUndefined();
  });

  it("holds the URL and the secret when both are set", async () => {
    vi.stubEnv("NEON_AUTH_BASE_URL", url);
    vi.stubEnv("NEON_AUTH_COOKIE_SECRET", secret);

    expect((await loadConfig()).neonAuth).toEqual({
      baseUrl: url,
      cookieSecret: secret,
    });
  });

  it.each([
    ["NEON_AUTH_BASE_URL", url],
    ["NEON_AUTH_COOKIE_SECRET", secret],
  ])("refuses %s without the other", async (name, value) => {
    vi.stubEnv("NEON_AUTH_BASE_URL", "");
    vi.stubEnv("NEON_AUTH_COOKIE_SECRET", "");
    vi.stubEnv(name, value);

    await expect(loadConfig()).rejects.toThrow(
      "Set both NEON_AUTH_BASE_URL and NEON_AUTH_COOKIE_SECRET, or neither.",
    );
  });

  it.each(["http://neon.example/auth", "neon.example/auth"])(
    "refuses the URL %s",
    async (value) => {
      vi.stubEnv("NEON_AUTH_BASE_URL", value);
      vi.stubEnv("NEON_AUTH_COOKIE_SECRET", secret);

      await expect(loadConfig()).rejects.toThrow(
        "Invalid NEON_AUTH_BASE_URL. Expected an https URL.",
      );
    },
  );

  it("refuses a secret under 32 characters, never echoing it", async () => {
    vi.stubEnv("NEON_AUTH_BASE_URL", url);
    vi.stubEnv("NEON_AUTH_COOKIE_SECRET", "hunter2-short");

    await expect(loadConfig()).rejects.toThrow(
      "Invalid NEON_AUTH_COOKIE_SECRET. Expected 32 characters or more.",
    );
    await expect(loadConfig()).rejects.not.toThrow("hunter2");
  });
});

describe.each([
  ["allowedEmails", "AUTH_ALLOWED_EMAILS"],
  ["adminEmails", "ADMIN_EMAILS"],
] as const)("config.%s", (key, name) => {
  // Every admin must be allowed to sign in; the cases that set the allowed
  // list itself override this.
  beforeEach(() => {
    vi.stubEnv("AUTH_ALLOWED_EMAILS", "@example.com,@plank.example");
  });

  it(`is empty when ${name} is unset or blank`, async () => {
    vi.stubEnv(name, " ");

    expect((await loadConfig())[key]).toEqual([]);
  });

  it("takes emails, trimmed and lowercased", async () => {
    vi.stubEnv(name, " Ana@Example.com , Bo@Plank.example ");

    expect((await loadConfig())[key]).toEqual([
      "ana@example.com",
      "bo@plank.example",
    ]);
  });

  it("skips the empty entry a trailing or doubled comma leaves", async () => {
    vi.stubEnv(name, "ana@example.com,, bo@plank.example,");

    expect((await loadConfig())[key]).toEqual([
      "ana@example.com",
      "bo@plank.example",
    ]);
  });

  it.each(["ana", "example.com", "ana@example", "a@b@example.com", "ana@"])(
    "refuses the entry %s, naming the setting",
    async (entry) => {
      vi.stubEnv(name, entry);

      await expect(loadConfig()).rejects.toThrow(`Invalid ${name} entry`);
    },
  );
});

describe("config.allowedEmails domains", () => {
  it("takes @domains beside emails", async () => {
    vi.stubEnv("AUTH_ALLOWED_EMAILS", " Ana@Example.com , @Plank.example ,");

    expect((await loadConfig()).allowedEmails).toEqual([
      "ana@example.com",
      "@plank.example",
    ]);
  });
});

describe("config.adminEmails must be allowed to sign in", () => {
  it("refuses an admin the allowed list doesn't cover, naming both variables", async () => {
    vi.stubEnv("ADMIN_EMAILS", "ana@example.com");
    vi.stubEnv("AUTH_ALLOWED_EMAILS", "bo@example.com");

    const error = await loadConfig().catch((e: Error) => e);

    expect(error).toBeInstanceOf(Error);
    const message = (error as Error).message;
    expect(message).toContain("ADMIN_EMAILS");
    expect(message).toContain("AUTH_ALLOWED_EMAILS");
    expect(message).toContain("ana@example.com");
  });

  it("refuses an admin when AUTH_ALLOWED_EMAILS is unset", async () => {
    vi.stubEnv("ADMIN_EMAILS", "ana@example.com");
    vi.stubEnv("AUTH_ALLOWED_EMAILS", "");

    await expect(loadConfig()).rejects.toThrow("AUTH_ALLOWED_EMAILS");
  });

  it.each([
    ["Bo@Example.com, ANA@example.com", "ana@example.com"],
    ["@example.com", "Ana@Example.com"],
  ])("accepts an admin listed as %s", async (allowed, admin) => {
    vi.stubEnv("ADMIN_EMAILS", admin);
    vi.stubEnv("AUTH_ALLOWED_EMAILS", allowed);

    expect((await loadConfig()).adminEmails).toEqual([admin.toLowerCase()]);
  });

  it("lets a domain cover only itself, not its subdomains", async () => {
    vi.stubEnv("ADMIN_EMAILS", "ana@mail.example.com");
    vi.stubEnv("AUTH_ALLOWED_EMAILS", "@example.com");

    await expect(loadConfig()).rejects.toThrow("ADMIN_EMAILS");
  });

  it("refuses when one of several admins isn't covered", async () => {
    vi.stubEnv("ADMIN_EMAILS", "ana@example.com, bo@other.example");
    vi.stubEnv("AUTH_ALLOWED_EMAILS", "@example.com");

    await expect(loadConfig()).rejects.toThrow("bo@other.example");
  });

  it.each(["", " "])(
    "ignores the allowed list with no admins (%j)",
    async (admins) => {
      vi.stubEnv("ADMIN_EMAILS", admins);
      vi.stubEnv("AUTH_ALLOWED_EMAILS", "bo@example.com");

      expect((await loadConfig()).adminEmails).toEqual([]);
    },
  );
});

describe("config.adminEmails domains", () => {
  it.each(["@example.com", "ana@example.com, @Example.com"])(
    "refuses %s, naming the variable and the entry and asking for emails",
    async (value) => {
      vi.stubEnv("ADMIN_EMAILS", value);

      const error = await loadConfig().catch((e: Error) => e);

      expect(error).toBeInstanceOf(Error);
      const message = (error as Error).message;
      expect(message).toContain("ADMIN_EMAILS");
      expect(message).toContain('"@example.com"');
      expect(message).toContain("emails only");
      expect(message).not.toContain("or a domain");
    },
  );
});

describe("config.githubMcpToken", () => {
  it("is undefined when unset or empty", async () => {
    vi.stubEnv("GITHUB_MCP_TOKEN", undefined);
    expect((await loadConfig()).githubMcpToken).toBeUndefined();

    vi.stubEnv("GITHUB_MCP_TOKEN", "");
    expect((await loadConfig()).githubMcpToken).toBeUndefined();
  });

  it("reads a fine-grained token", async () => {
    vi.stubEnv("GITHUB_MCP_TOKEN", "github_pat_abc_123");

    expect((await loadConfig()).githubMcpToken).toBe("github_pat_abc_123");
  });

  it("refuses a classic token, without showing it", async () => {
    vi.stubEnv("GITHUB_MCP_TOKEN", "ghp_secret");

    const error = await loadConfig().catch((error) => error);

    expect(String(error)).toContain("Invalid GITHUB_MCP_TOKEN");
    expect(String(error)).not.toContain("ghp_secret");
  });
});

describe("config.githubWebhookSecret", () => {
  it("is undefined when empty, and read when it's long enough", async () => {
    vi.stubEnv("GITHUB_WEBHOOK_SECRET", "");
    expect((await loadConfig()).githubWebhookSecret).toBeUndefined();

    vi.stubEnv("GITHUB_WEBHOOK_SECRET", "s".repeat(32));
    expect((await loadConfig()).githubWebhookSecret).toBe("s".repeat(32));
  });

  it("refuses a short secret, without showing it", async () => {
    vi.stubEnv("GITHUB_WEBHOOK_SECRET", "hunter2-short");

    const error = await loadConfig().catch((error) => error);

    expect(String(error)).toContain("Invalid GITHUB_WEBHOOK_SECRET");
    expect(String(error)).not.toContain("hunter2");
  });
});

describe("config.inngest", () => {
  it("leaves both keys unset when they're empty", async () => {
    vi.stubEnv("INNGEST_EVENT_KEY", "");
    vi.stubEnv("INNGEST_SIGNING_KEY", "");

    expect((await loadConfig()).inngest).toEqual({
      eventKey: undefined,
      signingKey: undefined,
    });
  });

  it("reads both keys", async () => {
    vi.stubEnv("INNGEST_EVENT_KEY", "event-key");
    vi.stubEnv("INNGEST_SIGNING_KEY", "signkey-prod-abc123");

    expect((await loadConfig()).inngest).toEqual({
      eventKey: "event-key",
      signingKey: "signkey-prod-abc123",
    });
  });

  it("refuses a signing key that isn't one", async () => {
    vi.stubEnv("INNGEST_SIGNING_KEY", "event-key");

    await expect(loadConfig()).rejects.toThrow("Invalid INNGEST_SIGNING_KEY");
  });
});
