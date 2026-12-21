import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

// `pnpm test:live` loads `.env.local` with Node's own flag, not the config.

const root = path.join(import.meta.dirname, "..");
const configText = readFileSync(
  path.join(root, "vitest.live.config.mts"),
  "utf8",
);
const script = (
  JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as {
    scripts: Record<string, string>;
  }
).scripts["test:live"];

describe("test:live", () => {
  it("starts Node with the env file flag and the live config", () => {
    expect(script).toContain("--env-file-if-exists=.env.local");
    expect(script).toContain("vitest.live.config.mts");
  });

  it("leaves reading the env file to Node", () => {
    expect(configText).not.toContain("parseEnv");
    expect(configText).not.toContain("readFileSync");
  });

  it("keeps the in-memory database and only live tests", () => {
    expect(configText).toContain('DATABASE_URL: "memory://"');
    expect(configText).toContain('include: ["src/**/*.live.test.ts"]');
  });

  it("starts without a .env.local", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "live-config-"));
    // Same flags as the script, with `list` so no test calls a model.
    const args = script
      .replace(/^node /, "")
      .split(" ")
      .map((arg) => (arg === "run" ? "list" : arg))
      .map((arg) =>
        arg.includes("/") || arg.endsWith(".mts") ? path.join(root, arg) : arg,
      );
    expect(() =>
      execFileSync(process.execPath, args, { cwd: dir, stdio: "pipe" }),
    ).not.toThrow();
  });
});
