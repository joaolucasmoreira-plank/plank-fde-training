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
