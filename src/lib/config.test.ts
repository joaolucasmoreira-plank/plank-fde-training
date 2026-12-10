import { afterEach, describe, expect, it, vi } from "vitest";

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

describe("config.chatModel", () => {
  it("is the first Anthropic model, the terminal's default, when CHAT_MODEL is unset or empty", async () => {
    vi.stubEnv("CHAT_MODEL", "");

    expect((await loadConfig()).chatModel).toBe("claude-haiku-5-5");
  });

  it("takes another model from the list", async () => {
    vi.stubEnv("CHAT_MODEL", "claude-sonnet-5-5");

    expect((await loadConfig()).chatModel).toBe("claude-sonnet-5-5");
  });

  it.each(["claude-opus-5-5", "qwen3.5:9b", "Claude-Haiku-5-5"])(
    "refuses %s, naming the setting and the models it takes",
    async (model) => {
      vi.stubEnv("CHAT_MODEL", model);

      await expect(loadConfig()).rejects.toThrow(
        `Invalid CHAT_MODEL "${model}". Expected one of: claude-haiku-5-5, claude-sonnet-5-5.`,
      );
    },
  );
});
