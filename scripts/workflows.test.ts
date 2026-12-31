import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

// CI runs with the repository checked out, so every action it uses must be
// the exact code we reviewed: a commit, never a tag or branch that can move.

const root = path.join(import.meta.dirname, "..");
const folder = path.join(root, ".github/workflows");

const workflows = readdirSync(folder)
  .filter((file) => /\.ya?ml$/.test(file))
  .map((file) => ({
    file,
    text: readFileSync(path.join(folder, file), "utf8"),
  }));

const uses = workflows.flatMap(({ file, text }) =>
  text
    .split("\n")
    .filter((line) => /^\s*(-\s+)?uses:/.test(line))
    .map((line) => ({ file, line: line.trim() })),
);

// `uses: owner/repo@<40 hex> # v1.2.3`
const pinned = /^(-\s+)?uses:\s+[\w.-]+\/[\w./-]+@[0-9a-f]{40}\s+#\s+v\d\S*$/;

describe("workflows", () => {
  it("has actions to check", () => {
    expect(uses.length).toBeGreaterThan(0);
  });

  it.each(uses)("$file pins `$line` to a commit", ({ line }) => {
    expect(line).toMatch(pinned);
  });

  it("rejects a tag or a branch", () => {
    expect("uses: actions/checkout@v7").not.toMatch(pinned);
    expect("uses: actions/checkout@main").not.toMatch(pinned);
    expect(
      "uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1",
    ).not.toMatch(pinned);
  });
});

// A commit of a fork's pull request could save a made-up pass for the next one.
describe("the check's cache", () => {
  it("isn't used for a fork's pull request", () => {
    const text = workflows.find(({ file }) => file === "check.yml")?.text;

    expect(text).toMatch(
      /uses: actions\/cache@.+\n +id: cache\n +if: github\.event_name == 'push' \|\| github\.event\.pull_request\.head\.repo\.full_name == github\.repository\n/,
    );
  });
});

// The evals run with a key that costs money, on code from pull requests.
describe("the evals' workflow", () => {
  const text = workflows.find(({ file }) => file === "eval.yml")?.text ?? "";
  const [trigger, smoke, nightly] = text.split(/^ {2}(?:smoke|nightly):$/m);
  const jobs = [
    { name: "smoke", job: smoke, environment: "evals" },
    { name: "nightly", job: nightly, environment: "evals_nightly" },
  ];
  const steps = (job: string) => job.split(/^ {6}- /m).slice(1);
  const key = "${{ secrets.ANTHROPIC_API_KEY }}";

  it.each(jobs)(
    "gives $name the key in the eval's step only, from its own environment",
    ({ job, environment }) => {
      expect(job.match(/\bsecrets\b.*/g)).toEqual([
        "secrets.ANTHROPIC_API_KEY }}",
      ]);
      const [step, ...others] = steps(job).filter((one) => one.includes(key));
      expect(step).toMatch(/^run: pnpm eval /);
      expect(others).toEqual([]);
      expect(job.match(/environment:.*/g)).toEqual([
        `environment: ${environment}`,
      ]);
    },
  );

  it("names no secret or environment outside the 2 jobs", () => {
    const rest = workflows.filter(({ file }) => file !== "eval.yml");
    for (const other of [trigger, ...rest.map(({ text }) => text)]) {
      expect(other).not.toMatch(/\bsecrets\b|environment:/);
    }
  });

  it("never runs a stranger's code with our secrets", () => {
    for (const { text } of workflows) {
      expect(text).not.toContain("pull_request_target");
    }
    // Whole, since an "or" in it would let them in
    const condition = /^ {4}if: >-\n((?: {6}.*\n)+)/m.exec(smoke)?.[1];
    expect(condition?.trim().split(/\s*\n\s*/)).toEqual([
      "github.event_name == 'pull_request' &&",
      "github.event.pull_request.head.repo.full_name == github.repository &&",
      "!startsWith(github.head_ref, 'fleet_') &&",
      "github.event.pull_request.user.login != 'dependabot[bot]'",
    ]);
  });

  it("lists only paths that exist", () => {
    const paths = [...trigger.matchAll(/^ {6}- "?!?([^"\n]+)"?$/gm)].map(
      ([, listed]) => listed.replace(/\/\*\*$/, ""),
    );
    expect(paths).toContain("src/lib/system-prompt.ts");
    expect(paths.filter((one) => !existsSync(path.join(root, one)))).toEqual(
      [],
    );
  });

  it("tests the pull request's own commit", () => {
    expect(steps(smoke)[0]).toMatch(/^uses: actions\/checkout@/);
    expect(steps(smoke)[0]).toContain(
      "ref: ${{ github.event.pull_request.head.sha }}",
    );
  });

  it.each(jobs)("gives $name only the rights it needs", ({ name, job }) => {
    expect(trigger).toMatch(/^permissions: \{\}$/m);
    expect(job.match(/[\w-]+: write$/gm)).toEqual([
      name === "smoke" ? "pull-requests: write" : "contents: write",
    ]);
    expect(steps(job)[0]).toContain("persist-credentials: false");
  });

  it.each(jobs)(
    "keeps $name off the cache, which unapproved code can write",
    ({ job }) => {
      expect(job).toContain("package-manager-cache: false");
      expect(job).not.toMatch(/^ *cache:/m);
    },
  );

  it.each(jobs)("puts no value inside $name's scripts", ({ job }) => {
    for (const step of steps(job)) {
      const script =
        /^ *(?:- )?run: ([^\n]*(?:\n {10,}[^\n]*|\n(?=\n))*)/m.exec(step);
      expect(script?.[1] ?? "").not.toContain("${{");
    }
  });
});

describe("dependabot", () => {
  it("updates GitHub Actions once a week, and nothing else", () => {
    const text = readFileSync(
      path.join(root, ".github/dependabot.yml"),
      "utf8",
    );
    expect(text).toMatch(/^version: 2$/m);
    expect([...text.matchAll(/package-ecosystem:\s*(\S+)/g)]).toHaveLength(1);
    expect(text).toMatch(/package-ecosystem:\s*"?github-actions"?\s*$/m);
    expect(text).toMatch(/directory:\s*"\/"\s*$/m);
    expect(text).toMatch(/interval:\s*"?weekly"?\s*$/m);
  });
});
