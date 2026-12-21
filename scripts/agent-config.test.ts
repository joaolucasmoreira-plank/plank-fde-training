import { execFileSync } from "node:child_process";
import {
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs";
import path from "node:path";

import { parse as parseToml } from "smol-toml";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  commands,
  commandsFolder,
  skillsFolder,
  toCommand,
} from "./sync-commands.mjs";

// Claude Code, Codex and OpenCode each read their own config. These tests
// fail when one of them drifts from the others or from the AGENTS.md files.

const root = path.join(import.meta.dirname, "..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");

// Each server as its URL, or as its command line.
const local = z
  .strictObject({ command: z.string(), args: z.array(z.string()) })
  .transform(({ command, args }) => [command, ...args]);
const url = z.strictObject({ url: z.url() }).transform(({ url }) => url);

const claude = z
  .object({
    mcpServers: z.record(
      z.string(),
      z.union([
        local,
        z
          .strictObject({ type: z.literal("http"), url: z.url() })
          .transform(({ url }) => url),
      ]),
    ),
  })
  .parse(JSON.parse(read(".mcp.json")));

const settings = z
  .object({
    permissions: z.object({
      allow: z.array(z.string()),
      deny: z.array(z.string()),
    }),
  })
  .parse(JSON.parse(read(".claude/settings.json")));

const codex = z
  .object({
    approval_policy: z.string(),
    default_permissions: z.string(),
    project_doc_max_bytes: z.number(),
    permissions: z.record(
      z.string(),
      z.object({
        extends: z.string(),
        filesystem: z.record(z.string(), z.record(z.string(), z.string())),
      }),
    ),
    mcp_servers: z.record(z.string(), z.union([local, url])),
  })
  .parse(parseToml(read(".codex/config.toml")));

const opencode = z
  .object({
    instructions: z.array(z.string()),
    mcp: z.object({
      servers: z.record(
        z.string(),
        z.union([
          z
            .strictObject({
              type: z.literal("local"),
              command: z.array(z.string()),
            })
            .transform(({ command }) => command),
          z
            .strictObject({ type: z.literal("remote"), url: z.url() })
            .transform(({ url }) => url),
        ]),
      ),
    }),
    permissions: z.array(
      z.strictObject({
        action: z.string(),
        resource: z.string(),
        effect: z.enum(["allow", "ask", "deny"]),
      }),
    ),
  })
  .parse(
    ts.parseConfigFileTextToJson("opencode.jsonc", read("opencode.jsonc"))
      .config,
  );

/** The folders' AGENTS.md files, tracked or new, without the root's. */
const nested = execFileSync(
  "git",
  ["ls-files", "--cached", "--others", "--exclude-standard", "*/AGENTS.md"],
  { cwd: root, encoding: "utf8" },
)
  .split("\n")
  .filter((file) => file && existsSync(path.join(root, file)))
  .sort();

describe("servers", () => {
  it("are the same 5 in the 3 configs", () => {
    expect(Object.keys(claude.mcpServers).sort()).toEqual([
      "database",
      "figma",
      "github",
      "linear",
      "posthog",
    ]);
    expect(codex.mcp_servers).toEqual(claude.mcpServers);
    expect(opencode.mcp.servers).toEqual(claude.mcpServers);
  });
});

describe("instructions", () => {
  it("in every folder are listed for OpenCode", () => {
    expect(nested).toContain("src/app/api/AGENTS.md");
    expect([...opencode.instructions].sort()).toEqual(nested);
  });

  it.each(["AGENTS.md", ...nested])(
    "in %s have a CLAUDE.md beside them that only imports them",
    (file) => {
      expect(read(path.join(path.dirname(file), "CLAUDE.md"))).toBe(
        "@AGENTS.md\n",
      );
    },
  );

  it("at the root fit in what Codex reads", () => {
    expect(statSync(path.join(root, "AGENTS.md")).size).toBeLessThan(
      codex.project_doc_max_bytes,
    );
  });
});

describe("skills", () => {
  it("reach Codex through .agents/skills", () => {
    expect(realpathSync(path.join(root, ".agents", "skills"))).toBe(
      realpathSync(skillsFolder),
    );
  });

  it("each have the OpenCode command `pnpm sync:commands` writes", () => {
    const written = new Map(
      readdirSync(commandsFolder).map((name) => [
        name,
        readFileSync(path.join(commandsFolder, name), "utf8"),
      ]),
    );
    expect(written).toEqual(commands());
  });
});

describe("toCommand", () => {
  const skill = (body: string) =>
    `---\nname: a\ndescription: Do it.\nallowed-tools: Bash(ls *)\n---\n${body}`;

  it("keeps only the description, and leaves shell lines to the agent", () => {
    expect(toCommand(skill("\nCheck $ARGUMENTS.\n\n!`ls src`\n"))).toBe(
      "---\ndescription: Do it.\n---\n\nCheck $ARGUMENTS.\n\nRun this and read its output:\n\n```sh\nls src\n```\n",
    );
  });

  it("refuses a shell command inside a sentence", () => {
    expect(() => toCommand(skill("Files: !`ls`\n"))).toThrow("alone");
  });

  it("refuses a skill without a description", () => {
    expect(() => toCommand("---\nname: a\n---\n")).toThrow("description");
  });
});

describe("permissions", () => {
  it("keep Claude Code from env files and rm -rf", () => {
    expect(settings.permissions.deny).toEqual(
      expect.arrayContaining([
        "Read(.env)",
        // Claude Code doesn't read [!e] as "not e": it would block .env.example
        // and leave .env.local readable.
        "Read(.env.[a-df-z]*)",
        "Bash(rm -rf *)",
      ]),
    );
  });

  it("keep Codex from env files, and have it ask", () => {
    expect(codex.approval_policy).toBe("on-request");
    expect(codex.permissions[codex.default_permissions]).toEqual({
      extends: ":workspace",
      filesystem: {
        ":workspace_roots": { "**/.env": "deny", "**/.env.[!e]*": "deny" },
      },
    });
  });

  it("keep OpenCode from env files, and have it ask before the shell", () => {
    // The last match wins, so the order matters.
    expect(opencode.permissions).toEqual([
      { action: "edit", resource: "*", effect: "allow" },
      { action: "shell", resource: "*", effect: "ask" },
      { action: "grep", resource: "*", effect: "deny" },
      { action: "read", resource: "*.env", effect: "deny" },
      { action: "read", resource: "*.env.*", effect: "deny" },
      { action: "read", resource: "*.env.example", effect: "allow" },
    ]);
  });
});
