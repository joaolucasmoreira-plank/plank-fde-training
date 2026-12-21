import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import { file, fleetSize, label, match, problems, tasksIn } from "./fleet.mjs";

// The fleet's agents work at the same time, so two tasks that change the same
// file would collide. These tests fail before that document reaches GitHub,
// and run the command against a stand-in for it.

const root = path.join(import.meta.dirname, "..");
const read = (name: string) => readFileSync(path.join(root, name), "utf8");

type Issue = Parameters<typeof match>[1][number];

const section = (n: number, issue = "new") => `## Task ${n}

Issue: ${issue}

### Goal

Goal ${n}.

### Acceptance criteria

- [ ] It works.

### Constraints

- None.

### Related code and docs

Changes: \`src/${n}.ts\`, \`src/${n}.test.ts\`

### Test

First, in \`src/${n}.test.ts\`: it works.
`;

/** 50 tasks: the first is issue #7 and the others are new. */
const sections = Array.from({ length: fleetSize }, (_, at) =>
  section(at + 1, at === 0 ? "#7 · Linear: WB-3" : "new"),
);
const document = ["# Tasks\n", ...sections].join("\n");

/** The document with one section changed. */
const edited = (n: number, from: string, to: string) => {
  expect(sections[n - 1]).toContain(from);
  return document.replace(
    sections[n - 1],
    sections[n - 1].replace(from, () => to),
  );
};

const issue = (number: number, title: string, rest: Partial<Issue> = {}) => ({
  number,
  title,
  body: "Old",
  state: "OPEN",
  labels: [],
  ...rest,
});

/** A GitHub that holds its issues in memory, and fails on `failAt`'s title. */
function github(issues: Issue[], failAt?: string) {
  const calls: string[][] = [];
  const gh = (args: string[], input = "") => {
    calls.push(args);
    const value = (flag: string) => args[args.indexOf(flag) + 1];
    const [noun, verb, number] = args;
    if (noun === "label") return "";
    if (verb === "list") return JSON.stringify(issues);
    if (value("--title") === failAt) throw new Error("HTTP 502");
    if (verb === "create") {
      issues.push(
        issue(100 + issues.length, value("--title"), {
          body: input,
          labels: [{ name: value("--label") }],
        }),
      );
      return "";
    }
    const found = issues.find((each) => each.number === Number(number));
    if (verb !== "edit" || !found) throw new Error(`gh ${args.join(" ")}`);
    found.title = value("--title");
    found.body = input;
    found.labels.push({ name: value("--add-label") });
    return "";
  };
  return { gh, issues, changes: () => calls.filter(([, v]) => v !== "list") };
}

describe("docs/fleet-tasks.md", () => {
  const tasks = read("docs/fleet-tasks.md");

  it("holds 50 whole tasks that change different files", () => {
    expect(problems(tasksIn(tasks))).toEqual([]);
  });

  // The repository and its issues are public.
  it("names no person and links no private workspace", () => {
    expect(tasks.match(/[\w.+-]+@[\w-]+\.[a-z]{2,}|linear\.app/gi)).toBeNull();
  });

  it("uses the fields of the task form, Test included", () => {
    const form = read(".github/ISSUE_TEMPLATE/task.yml");
    for (const { name } of tasksIn(tasks)[0].fields) {
      expect(form).toContain(`label: ${name}\n`);
    }
    expect(form).toMatch(/id: test\n(?: {4}.*\n)*? {6}required: true\n/);
  });
});

describe("tasksIn", () => {
  it("reads a document with Windows line endings the same", () => {
    // The real one: its fields run over several lines.
    const tasks = read("docs/fleet-tasks.md").replaceAll("\r\n", "\n");
    expect(tasksIn(tasks.replaceAll("\n", "\r\n"))).toEqual(tasksIn(tasks));
  });
});

describe("problems", () => {
  it("accepts 50 tasks that change different files", () => {
    expect(problems(tasksIn(document))).toEqual([]);
  });

  it.each(["./src/1.ts", "src//1.ts", "src/a/../1.ts", "/src/1.ts", "../1.ts"])(
    "names %s, which could hide a shared file",
    (file) => {
      const tasks = tasksIn(edited(2, "`src/2.ts`", `\`${file}\``));
      expect(problems(tasks)).toEqual([
        `"Task 2" needs \`${file}\` as a plain path from the root.`,
      ]);
    },
  );

  it.each([
    [
      "a shared file",
      edited(2, "`src/2.ts`", "`src/1.ts`"),
      '`src/1.ts` is changed by "Task 1" and "Task 2".',
    ],
    [
      "a missing field",
      edited(2, "### Constraints\n\n- None.\n\n", ""),
      '"Task 2" needs the fields Goal, Acceptance criteria, Constraints, Related code and docs, Test, in that order.',
    ],
    ["an empty field", edited(2, "Goal 2.", ""), '"Task 2" has an empty Goal.'],
    [
      "a test of another task",
      edited(2, "in `src/2.test.ts`", "in `src/3.test.ts`"),
      '"Task 2" names no test file from its `Changes:` line in Test.',
    ],
    [
      "no issue line",
      edited(2, "Issue: new", "Issue: soon"),
      '"Task 2" needs an `Issue: #<number>` or `Issue: new` line.',
    ],
    [
      "a repeated issue",
      edited(2, "Issue: new", "Issue: #7"),
      "More than one task is #7.",
    ],
    [
      "a repeated title",
      edited(2, "## Task 2\n", "## Task 3\n"),
      'More than one task is called "Task 3".',
    ],
    [
      "a missing task",
      document.replace(sections[1], ""),
      "There are 49 tasks, not 50.",
    ],
  ])("reports %s", (_, text, problem) => {
    expect(problems(tasksIn(text))).toEqual([problem]);
  });

  it.each([
    ["no list of files", edited(2, "Changes: ", "Files: ")],
    [
      "a second list of files",
      edited(2, "\n### Test", "Changes: `src/1.ts`\n\n### Test"),
    ],
  ])("reports %s, which leaves its test unnamed too", (_, text) => {
    expect(problems(tasksIn(text))).toEqual([
      '"Task 2" needs one `Changes:` line with each file in backticks.',
      '"Task 2" names no test file from its `Changes:` line in Test.',
    ]);
  });
});

describe("file", () => {
  const ours = { labels: [{ name: label }] };
  const run = (text: string, gh: ReturnType<typeof github>["gh"]) => {
    const log = vi.fn<(line: string) => void>();
    file(text, { gh, log });
    return log.mock.calls.map(([line]) => line);
  };

  it("updates the listed issue, creates the others and labels all 50", () => {
    const { gh, issues } = github([
      issue(7, "Old title", { labels: [{ name: "bug" }] }),
      issue(8, "Someone else's"),
    ]);
    const lines = run(document, gh);

    expect(lines).toHaveLength(fleetSize);
    expect(lines.slice(0, 2)).toEqual(["update: #7 Task 1", "create: Task 2"]);
    const [first, other, second] = issues;
    expect(first.title).toBe("Task 1");
    expect(first.body).toMatch(/^Linear: WB-3\n\n### Goal\n\nGoal 1\./);
    expect(first.labels).toEqual([{ name: "bug" }, { name: label }]);
    expect(other).toEqual(issue(8, "Someone else's"));
    expect(second.body).toMatch(/^### Goal\n\nGoal 2\.[^]*: it works\.$/);
    expect(
      issues.filter(({ labels }) => labels.some(({ name }) => name === label)),
    ).toHaveLength(fleetSize);
  });

  it("changes no issue on a second run", () => {
    const { gh, issues } = github([issue(7, "Old title")]);
    run(document, gh);
    const after = structuredClone(issues);

    const lines = run(document, gh);
    expect(lines.every((line) => line.startsWith("keep: "))).toBe(true);
    expect(issues).toEqual(after);
  });

  it.each<[string, Partial<Issue>, string]>([
    ["keeps an issue saved with other line ends", {}, "keep"],
    ["updates an edited title", { title: "Edited" }, "update"],
    ["updates an edited body", { body: "Edited" }, "update"],
    ["adds a missing label", { labels: [] }, "update"],
  ])("%s", (_, change, verb) => {
    const body = tasksIn(document)[0].body.replaceAll("\n", "\r\n") + "\r\n";
    const { gh } = github([issue(7, "Task 1", { body, ...ours, ...change })]);
    expect(run(document, gh)[0]).toBe(`${verb}: #7 Task 1`);
  });

  it("creates a task instead of taking over an unlabeled issue", () => {
    const theirs = issue(8, "Task 2");
    const { gh, issues } = github([issue(7, "Old"), theirs]);
    expect(run(document, gh)[1]).toBe("create: Task 2");
    expect(issues[1]).toEqual(issue(8, "Task 2"));
  });

  it("changes nothing in a dry run, and says what it would do", () => {
    const { gh, changes } = github([issue(7, "Old title")]);
    const log = vi.fn<(line: string) => void>();
    file(document, { gh, log, dryRun: true });
    expect(changes()).toEqual([]);
    expect(log.mock.calls.slice(0, 2)).toEqual([
      ["Would update: #7 Task 1"],
      ["Would create: Task 2"],
    ]);
  });

  it.each([
    [
      "a problem in the document",
      edited(2, "Goal 2.", ""),
      [issue(7, "Old")],
      '"Task 2" has an empty Goal.',
    ],
    [
      "a listed issue that is closed",
      document,
      [issue(7, "Old", { state: "CLOSED" })],
      '"Task 1" is #7, which is closed.',
    ],
    [
      "a listed issue that doesn't exist",
      document,
      [],
      '"Task 1" is #7, which doesn\'t exist.',
    ],
    [
      "two issues with a new task's title",
      document,
      [issue(7, "Old"), issue(8, "Task 2", ours), issue(9, "Task 2", ours)],
      'More than one issue is called "Task 2".',
    ],
    [
      "a new task with a listed issue's title",
      document,
      [issue(7, "Task 2", ours)],
      "More than one task matches #7.",
    ],
    [
      "another open issue with the label",
      document,
      [issue(7, "Old"), issue(8, "Other", ours)],
      "#8 is labeled fleet but isn't a task.",
    ],
  ])("stops before any change at %s", (_, text, issues, problem) => {
    const { gh, changes } = github(issues);
    expect(() => run(text, gh)).toThrow(`Nothing was filed.\n${problem}`);
    expect(changes()).toEqual([]);
  });

  it("says where it stopped, and carries on from there", () => {
    const issues = [issue(7, "Old title")];
    expect(() => run(document, github(issues, "Task 4").gh)).toThrow(
      'Stopped at "Task 4", with 3 of 50 tasks done. Run it again to carry on.',
    );
    expect(issues).toHaveLength(3);

    const lines = run(document, github(issues).gh);
    expect(lines.slice(2, 4)).toEqual(["keep: #102 Task 3", "create: Task 4"]);
    expect(issues).toHaveLength(fleetSize);
  });
});
