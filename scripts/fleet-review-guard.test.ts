import { execFileSync } from "node:child_process";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { readsOnly } from "./fleet-review-guard.mjs";

const a = "a".repeat(40);
const b = "b".repeat(40);

describe("readsOnly", () => {
  it.each([
    `git diff ${a}...${b}`,
    `git diff --stat ${a}...${b} -- src/lib/chat.ts`,
    `git show ${b}:src/app/requests/new/page.tsx`,
    `git show "${b}:src/app/requests/[id]/page.tsx"`,
    `git log --oneline -5 ${b}`,
    `git cat-file -e ${b}`,
    "git rev-parse HEAD",
    "gh pr view 250 --json number,title,baseRefOid,headRefOid",
    "gh issue view 20 --json title,body",
    "gh issue view 20 --json body --jq .body",
  ])("allows %s", (command) => {
    expect(readsOnly(command)).toBe(true);
  });

  it.each([
    "pnpm test --config=../x/x.config.ts",
    "node x.mjs",
    "cat AGENTS.md",
    // Every way git would read or write outside the folder.
    "git diff AGENTS.md ./../../main/.env.local",
    'git diff AGENTS.md "../../main/.env.local"',
    "git diff docs/../../../main/.env.local AGENTS.md",
    "git diff --no-index a b",
    "git diff /dev/null /etc/passwd",
    `git diff --output=x ${a}...${b}`,
    "git diff AGENTS.md =/etc/x",
    `git diff ${a} -- =node`,
    `git diff ${a} -- ../x`,
    "git show stash",
    "git log -p some_branch",
    `git diff --ext-diff ${a}...${b}`,
    `git diff -O/etc/passwd ${a}...${b}`,
    `git show ${b}:../../x`,
    "git -c core.pager=x log",
    "git push origin HEAD:main",
    "git fetch origin",
    // Everything a shell would run or fill in.
    `git diff ${a}...${b}; id`,
    `git diff ${a}...${b} | sh`,
    `git diff ${a}...${b} > x`,
    `git diff ${a}...${b}\nid`,
    `git show $(id)`,
    'git show "$HOME"',
    "git show `id`",
    "git show ~/x",
    // Other repositories, and what isn't a read.
    "gh issue view 1 -R someone/private --json body",
    "gh pr view https://github.com/someone/private/pull/1 --json body",
    "gh pr merge 250",
    "gh pr view 250 --json body --jq env",
    "gh api user",
    "",
  ])("refuses %s", (command) => {
    expect(readsOnly(command)).toBe(false);
  });

  it("answers Claude Code's hook", () => {
    const guard = path.join(import.meta.dirname, "fleet-review-guard.mjs");
    const decide = (command: string) =>
      JSON.parse(
        execFileSync(process.execPath, [guard], {
          input: JSON.stringify({ tool_input: { command } }),
          encoding: "utf8",
        }),
      ).hookSpecificOutput.permissionDecision;
    expect(decide(`git show ${a}`)).toBe("allow");
    expect(decide("pnpm test")).toBe("deny");
  });
});
