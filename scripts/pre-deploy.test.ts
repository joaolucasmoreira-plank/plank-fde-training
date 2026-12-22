import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

// The /pre-deploy skill's search for console.log must report one in src/, but
// not one in a test file, or it fails on every run and people ignore it.

const root = path.join(import.meta.dirname, "..");
const skill = readFileSync(
  path.join(root, ".claude/skills/pre-deploy/SKILL.md"),
  "utf8",
);

const search = (() => {
  const section = skill.split("## console.log under src/")[1];
  const line = section?.match(/^!`(.+)`$/m)?.[1];
  if (!line) throw new Error("SKILL.md has no console.log search");
  return line;
})();

const run = (cwd: string) =>
  execFileSync("sh", ["-c", search], { cwd, encoding: "utf8" }).trim();

const folders: string[] = [];
const folder = () => {
  const made = mkdtempSync(path.join(tmpdir(), "pre-deploy-"));
  folders.push(made);
  return made;
};

afterEach(() => {
  for (const made of folders.splice(0)) rmSync(made, { recursive: true });
});

describe("pre-deploy's console.log search", () => {
  it("reports src/ but not its test files", () => {
    const cwd = folder();
    mkdirSync(path.join(cwd, "src"));
    for (const file of ["a.ts", "a.test.ts", "b.test.tsx"]) {
      writeFileSync(path.join(cwd, "src", file), 'console.log("hi");\n');
    }

    const files = run(cwd)
      .split("\n")
      .map((line) => line.split(":")[0]);

    expect(files).toEqual(["src/a.ts"]);
  });

  it("finds nothing in the repository", () => {
    expect(run(root)).toBe("RESULT: grep exit 1");
  });

  it("says the search failed when there's no src/", () => {
    expect(run(folder())).toBe("RESULT: grep exit 2");
  });
});
