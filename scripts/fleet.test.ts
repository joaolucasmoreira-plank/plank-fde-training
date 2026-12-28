import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import {
  board,
  branchOf,
  brief,
  briefTimes,
  checksOf,
  cloudSession,
  dispatch,
  file,
  label,
  match,
  parseFleet,
  print,
  problems,
  tasksIn,
} from "./fleet.mjs";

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

const fleetSize = 50;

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

// Every document in the folder holds tasks, except the results.
const documents = readdirSync(path.join(root, "docs/fleet")).filter(
  (name) => name.endsWith(".md") && name !== "results.md",
);

describe.each(documents)("docs/fleet/%s", (name) => {
  const tasks = read(`docs/fleet/${name}`);

  it("holds whole tasks that change different files", () => {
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
    const tasks = read("docs/fleet/tasks-1.md").replaceAll("\r\n", "\n");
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
    ["a document with no task", "# Tasks\n", "There are no tasks."],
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

type Job = Parameters<typeof board>[0][number];
type Pull = Parameters<typeof board>[1][number];
type Fleet = Parameters<typeof board>[2];
type Entry = Fleet[string];

const start = Date.parse("2026-12-21T12:00:00Z");
const at = (minutes: number) =>
  new Date(start + minutes * 60_000).toISOString();
const uuid = "3f0e8a52-6f0b-4c1e-9a59-0d8f5a1f2b3c";

const job = (number: number, rest: Partial<Job> = {}): Job => ({
  number,
  title: `Task ${number}`,
  body: "### Goal",
  state: "OPEN",
  ...rest,
});
const localEntry = (number: number, rest = {}): Entry => ({
  lane: "local",
  branch: `fleet_${number}_task_${number}`,
  startedAt: at(0),
  session: uuid,
  pid: 42,
  ...rest,
});
const cloudEntry = (number: number, rest = {}): Entry => ({
  lane: "cloud",
  branch: `fleet_${number}_task_${number}`,
  startedAt: at(0),
  session: "session_0123456789abc",
  ...rest,
});
const pullOf = (number: number, rest: Partial<Pull> = {}): Pull => ({
  number: 900 + number,
  state: "OPEN",
  headRefName: `fleet_${number}_task_${number}`,
  headRefOid: "a".repeat(40),
  baseRefName: "main",
  isCrossRepository: false,
  body: "",
  createdAt: at(7),
  updatedAt: at(7),
  statusCheckRollup: [],
  ...rest,
});

describe("board", () => {
  const row = (
    entry: Entry | undefined,
    {
      pulls = [],
      processes = "",
      minutes = 20,
      state = "OPEN",
    }: {
      pulls?: Pull[];
      processes?: string;
      minutes?: number;
      state?: string;
    } = {},
  ) => {
    const fleet: Fleet = entry ? { 7: entry } : {};
    const now = Date.parse(at(minutes));
    return board([job(7, { state })], pulls, fleet, processes, now)[0];
  };
  const alive = `claude -p --session-id ${uuid}`;

  it("shows a task nobody took as queued", () => {
    expect(row(undefined)).toMatchObject({ state: "queued", busy: false });
  });

  it("shows a local agent as running while its process is there", () => {
    expect(row(localEntry(7), { processes: alive })).toMatchObject({
      state: "running",
      busy: true,
      minutes: 20,
    });
  });

  it("doesn't take another process for the agent", () => {
    expect(row(localEntry(7), { processes: "42 vim" }).state).toBe("failed");
  });

  it("gives a start 10 minutes before it counts as failed", () => {
    const starting = localEntry(7, { pid: undefined });
    expect(row(starting, { minutes: 9 }).state).toBe("running");
    expect(row(starting, { minutes: 10 }).state).toBe("failed");
  });

  it("gives a cloud agent 60 minutes to open a pull request", () => {
    expect(row(cloudEntry(7), { minutes: 59 }).state).toBe("running");
    expect(row(cloudEntry(7), { minutes: 60 }).state).toBe("failed");
  });

  it("stops the minutes at the pull request, and frees a cloud slot", () => {
    const pulls = [pullOf(7)];
    expect(row(cloudEntry(7), { pulls })).toMatchObject({
      state: "pull request",
      busy: false,
      minutes: 7,
    });
    // A local agent may still be finishing on this machine.
    expect(row(localEntry(7), { pulls, processes: alive }).busy).toBe(true);
  });

  it("finds a pull request by the issue it closes, without an entry", () => {
    const pulls = [
      pullOf(7, { headRefName: "by_hand", body: "Closes WB-1. Closes #7." }),
    ];
    expect(row(undefined, { pulls }).state).toBe("pull request");
  });

  it.each([
    ["from a fork", { isCrossRepository: true, body: "Closes #7." }],
    ["for issue #70", { headRefName: "other", body: "Closes #70." }],
    ["that was closed", { state: "CLOSED" }],
  ])("ignores a pull request %s", (_, rest) => {
    expect(row(undefined, { pulls: [pullOf(7, rest)] }).state).toBe("queued");
    expect(row(localEntry(7), { pulls: [pullOf(7, rest)] }).state).toBe(
      "failed",
    );
  });

  it("shows a merged pull request, and an issue closed without one", () => {
    const pulls = [pullOf(7, { state: "MERGED" })];
    expect(row(localEntry(7), { pulls, state: "CLOSED" }).state).toBe("merged");
    expect(row(undefined, { state: "CLOSED" }).state).toBe("closed");
  });

  it("gives a pull request's CI 2 hours from its last push", () => {
    const late = (updatedAt: string) =>
      row(cloudEntry(7), {
        pulls: [pullOf(7, { updatedAt })],
        minutes: 300,
      }).late;
    expect(late(at(170))).toBe(true);
    expect(late(at(290))).toBe(false);
  });

  it("prints each task's state, lane, minutes and title, and the totals", () => {
    const rows = board(
      [job(9), job(8), job(7)],
      [pullOf(8, { statusCheckRollup: [{ state: "SUCCESS" }] })],
      { 7: localEntry(7), 8: cloudEntry(8) },
      alive,
      Date.parse(at(20)),
    );
    const lines = print(rows).split("\n");
    expect(lines[0]).toMatch(/^#7 +running +local +20m +Task 7$/);
    expect(lines[1]).toMatch(/^#8 +PR #908, CI passed +cloud +7m +Task 8$/);
    expect(lines[2]).toMatch(/^#9 +queued +- +- +Task 9$/);
    expect(lines.at(-1)).toBe("1 running, 1 pull request, 1 queued");
  });
});

describe("checksOf", () => {
  const done = (conclusion: string) => ({ status: "COMPLETED", conclusion });
  it.each([
    ["no checks yet", []],
    ["CI passed", [done("SUCCESS"), done("SKIPPED"), { state: "SUCCESS" }]],
    ["CI running", [done("SUCCESS"), { status: "IN_PROGRESS" }]],
    ["CI running", [{ state: "PENDING" }]],
    ["CI failed", [done("FAILURE"), { status: "QUEUED" }]],
    ["CI failed", [done("CANCELLED")]],
  ])("says %s", (says, statusCheckRollup) => {
    expect(checksOf(pullOf(7, { statusCheckRollup }))).toBe(says);
  });
});

describe("parseFleet", () => {
  it("reads both lanes, with the head commit reviewed", () => {
    const fleet = {
      7: localEntry(7, { reviewed: "a".repeat(40) }),
      8: cloudEntry(8),
    };
    expect(parseFleet(JSON.stringify(fleet))).toEqual(fleet);
  });

  it.each([
    ["half a file", '{"7": {'],
    ["a task that isn't a number", JSON.stringify({ x: cloudEntry(7) })],
    ["an unknown lane", JSON.stringify({ 7: { ...cloudEntry(7), lane: "x" } })],
    ["a missing branch", JSON.stringify({ 7: { lane: "cloud" } })],
    [
      "a cloud entry with a pid",
      JSON.stringify({ 7: cloudEntry(7, { pid: 1 }) }),
    ],
  ])("refuses %s", (_, text) => {
    expect(() => parseFleet(text)).toThrow();
  });
});

describe("branchOf", () => {
  it("is snake_case, with nothing a shell or git would read", () => {
    const title = "Don't `rm` $(x); Load .env.local for -- live tests";
    expect(branchOf(job(64, { title }))).toBe("fleet_64_don_t_rm_x_load");
  });
});

describe("brief", () => {
  const author = { name: "me", email: "1+me@users.noreply.github.com" };
  const options = {
    branch: "fleet_7_task_7",
    repo: "me/repo",
    author,
    retry: false,
  };
  const local = brief(job(7, { body: "Linear: WB-39\n\n### Goal" }), {
    ...options,
    lane: "local",
    session: uuid,
  });
  const cloud = brief(job(7), { ...options, lane: "cloud" });

  it.each([
    ["local", local],
    ["cloud", cloud],
  ])("gives a %s agent its task and its rules", (_, text) => {
    for (const part of [
      "#7",
      "`fleet_7_task_7`",
      "Write the test first and see it fail",
      "one commit",
      "`Closes #7`",
      "Take it only from that description",
      "Change only the files",
      "Never merge",
      "Never name Claude",
      "gh api repos/me/repo/pulls",
      ".github/pull_request_template.md",
      "`## Brief`, `## Plan`, `## Session` and `## Checks`, in that order, and no other",
      "never a link",
    ]) {
      expect(text).toContain(part);
    }
  });

  it("names the local session, the Linear ticket and the light checks", () => {
    expect(local).toContain(`Claude Code: ${uuid}`);
    expect(local).toContain("Closes WB-39. Closes #7.");
    expect(local).toContain("Don't run `pnpm check`");
    expect(cloud).not.toContain("WB-");
  });

  it("has a cloud agent install Node 26 and run the full check", () => {
    expect(cloud.indexOf("Node 26")).toBeLessThan(
      cloud.indexOf("the test first"),
    );
    expect(cloud).toContain("pnpm install --frozen-lockfile");
    expect(cloud).toContain("Check with `pnpm check`");
    expect(cloud).toContain("$CLAUDE_CODE_REMOTE_SESSION_ID");
  });

  it("has a cloud agent commit as the person and drop the Generated line", () => {
    expect(cloud).toContain(
      'git -c user.name="me" -c user.email="1+me@users.noreply.github.com" commit',
    );
    expect(cloud).toContain('If your session added a "Generated" line');
    expect(local).not.toContain("user.name");
    expect(local).not.toContain('a "Generated" line');
  });

  it("has #202 reproduce the race on Postgres first", () => {
    const race = brief(job(202), { ...options, lane: "local", session: uuid });
    expect(race).toContain("reproduce the failure the task describes");
    expect(local).not.toContain("reproduce the failure");
  });

  it("has a cloud retry start from the branch the first agent pushed", () => {
    const cloud = {
      lane: "cloud",
      branch: "fleet_7_x",
      repo: "me/repo",
      author,
    } as const;
    expect(brief(job(7), { ...cloud, retry: true })).toContain(
      "made from `origin/fleet_7_x` if it exists",
    );
    expect(brief(job(7), { ...cloud, retry: false })).toContain(
      "made from `origin/main`",
    );
  });

  it("tells a retry that an agent was there before", () => {
    const text = brief(job(7), { ...options, lane: "cloud", retry: true });
    expect(text).toContain("An earlier agent failed");
    expect(cloud).not.toContain("An earlier agent failed");
  });
});

describe("cloudSession", () => {
  it("finds the session's id in what the terminal shows", () => {
    expect(cloudSession("\u001b[1mCreated\u001b[0m")).toBeUndefined();
    expect(
      cloudSession(
        "https://claude.ai/code/\u001b[1msession_01AbCdEfGh23\u001b[0m\r\n",
      ),
    ).toBe("session_01AbCdEfGh23");
  });

  it("waits for the rest of an id that came in two parts", () => {
    expect(cloudSession("claude.ai/code/session_01AbCdEfGh")).toBeUndefined();
    expect(cloudSession("claude.ai/code/session_01AbCdEfGh23\r\n")).toBe(
      "session_01AbCdEfGh23",
    );
  });

  it("never uploads the repository", () => {
    expect(() =>
      cloudSession("\u001b[1mUpload this repository to Anthropic?"),
    ).toThrow("Claude GitHub App");
  });
});

/**
 * A fleet in memory. Each round is a minute, and an agent opens its pull
 * request after `takes` minutes, or ends without one when it's in `fails`.
 */
function world(
  numbers: number[],
  {
    fleet = {},
    takes = 2,
    fails = [],
    refuse = () => false,
  }: {
    fleet?: Fleet;
    takes?: number;
    fails?: number[];
    refuse?: (number: number, round: number) => boolean;
  } = {},
) {
  let round = 0;
  let state = fleet;
  const alive = new Map<number, number>();
  const pulls: Pull[] = [];
  const starts: string[] = [];
  const most = { local: 0, cloud: 0 };
  const log: string[] = [];
  const look = () => {
    const processes = [...alive.keys()]
      .map((number) => state[number]?.session)
      .join("\n");
    return board(
      numbers.map((number) => job(number)),
      pulls,
      state,
      processes,
      Date.parse(at(round)),
    );
  };
  return {
    starts,
    most,
    log,
    fleet: () => state,
    run: (options: Partial<Parameters<typeof dispatch>[0]> = {}) =>
      dispatch({
        limits: { local: 2, cloud: 3 },
        look,
        load: () => structuredClone(state),
        save: (next) => {
          state = parseFleet(JSON.stringify(next));
        },
        start: async ({ number }, entry, retry) => {
          // Saved before it starts, so a stop here can't start it twice.
          expect(state[number]).toEqual(entry);
          if (refuse(number, round)) throw new Error("No room");
          starts.push(`${number} ${entry.lane}${retry ? " again" : ""}`);
          alive.set(number, round);
          const running = [...alive.keys()].filter(
            (each) => state[each]?.lane === entry.lane,
          );
          most[entry.lane] = Math.max(most[entry.lane], running.length);
          return entry.lane === "local"
            ? { ...entry, pid: number }
            : { ...entry, session: `session_${number}` };
        },
        wait: async () => {
          round += 1;
          if (round > 200) throw new Error("It never ends");
          for (const [number, since] of alive) {
            if (round - since < takes) continue;
            alive.delete(number);
            if (!fails.includes(number)) pulls.push(pullOf(number));
          }
        },
        now: () => Date.parse(at(round)),
        log: (line) => log.push(line),
        ...options,
      }),
  };
}

describe("dispatch", () => {
  const ten = Array.from({ length: 10 }, (_, n) => n + 1);

  it("fills local, then cloud, within the limits, until none is queued", async () => {
    const { run, starts, most } = world(ten);
    await run();
    expect(starts.slice(0, 5)).toEqual([
      "1 local",
      "2 local",
      "3 cloud",
      "4 cloud",
      "5 cloud",
    ]);
    expect(
      starts.map((each) => parseInt(each)).toSorted((a, b) => a - b),
    ).toEqual(ten);
    expect(most).toEqual({ local: 2, cloud: 3 });
  });

  it("logs a failed start and tries it again the next round", async () => {
    const { run, starts, log } = world([1, 2, 3], {
      refuse: (number, round) => number === 1 && round === 0,
    });
    await run();
    expect(log).toContain("Didn't start: #1 local, will try again. No room");
    expect(starts).toEqual(["2 local", "3 cloud", "1 local"]);
  });

  it("starts nothing twice when it runs again", async () => {
    const first = world(ten, { takes: 500 });
    await expect(
      first.run({ wait: () => Promise.reject(new Error("^C")) }),
    ).rejects.toThrow("^C");
    expect(first.starts).toHaveLength(5);
    await expect(
      first.run({ wait: () => Promise.reject(new Error("^C")) }),
    ).rejects.toThrow("^C");
    expect(first.starts).toHaveLength(5);
  });

  it("only says what it would start in a dry run", async () => {
    const { run, starts, log, fleet } = world(ten);
    await run({ dryRun: true });
    expect(log).toHaveLength(5);
    expect(log[2]).toBe("Would start: #3 cloud Task 3");
    expect(starts).toEqual([]);
    expect(fleet()).toEqual({});
  });

  it("starts a failed task again only when told to", async () => {
    const failed = { 1: localEntry(1), 2: localEntry(2) };
    const { run, starts } = world([1, 2], { fleet: failed });
    await run();
    expect(starts).toEqual([]);
    await run({ retry: [2] });
    expect(starts).toEqual(["2 local again"]);
  });

  it("refuses to retry a task that hasn't failed", async () => {
    const { run, starts } = world([1, 2]);
    await expect(run({ retry: [2] })).rejects.toThrow(
      "#2 is queued, not failed.",
    );
    await expect(run({ retry: [5] })).rejects.toThrow("#5 is not a task");
    expect(starts).toEqual([]);
  });

  it("keeps a failed task failed when its retry doesn't start", async () => {
    const failed = { 1: localEntry(1) };
    const { run, fleet } = world([1], { fleet: failed, refuse: () => true });
    await expect(
      run({ retry: [1], limits: { local: 1, cloud: 0 } }),
    ).rejects.toThrow("3 failures in a row (local)");
    expect(fleet()).toEqual(failed);
  });

  it("stops after 3 agents in a row open no pull request", async () => {
    const { run, starts, log } = world(ten, { fails: ten });
    await expect(run({ limits: { local: 1, cloud: 0 } })).rejects.toThrow(
      "3 failures in a row (local)",
    );
    expect(starts).toHaveLength(3);
    expect(log).toContain("#1 failed: its local agent opened no pull request.");
  });

  it("stays stopped when an agent succeeds in the same round", async () => {
    const { run, starts } = world(ten, { fails: [1, 2, 3] });
    await expect(run({ limits: { local: 4, cloud: 0 } })).rejects.toThrow(
      "3 failures in a row (local)",
    );
    expect(starts).toHaveLength(4);
  });

  it("keeps a started task's entry when its process can't be saved", async () => {
    const { run, starts, fleet } = world([1]);
    let saves = 0;
    const stop = run({
      limits: { local: 1, cloud: 0 },
      save: (next) => {
        saves += 1;
        if (saves === 2) throw new Error("Disk full");
        const kept = fleet();
        delete kept[1];
        Object.assign(kept, next);
      },
    });
    await expect(stop).rejects.toThrow("Disk full");
    expect(starts).toEqual(["1 local"]);
    expect(fleet()[1]).toMatchObject({ lane: "local" });
  });

  it("carries on in the other lane when one keeps failing", async () => {
    const { run, starts, fleet } = world(ten, {
      refuse: (number) => fleet()[number]?.lane === "cloud",
    });
    await run();
    expect(starts).toHaveLength(10);
    expect(starts.every((each) => each.endsWith("local"))).toBe(true);
  });

  it.each([202, 204])("keeps #%s on this machine, first", async (n) => {
    const { run, starts } = world([1, 2, n]);
    await run({ limits: { local: 1, cloud: 3 } });
    expect(starts[0]).toBe(`${n} local`);
    await expect(
      world([n]).run({ limits: { local: 0, cloud: 3 } }),
    ).rejects.toThrow("no lane with a slot");
  });
});

describe("briefTimes", () => {
  it("reads when each issue first got the fleet label", () => {
    const calls: string[][] = [];
    const event = (createdAt: string, name: string) => ({
      createdAt,
      label: { name },
    });
    const page = (nodes: unknown[]) => ({
      data: { repository: { issues: { nodes } } },
    });
    const times = briefTimes((args) => {
      calls.push(args);
      return JSON.stringify([
        page([
          {
            number: 20,
            timelineItems: {
              nodes: [
                event("2026-12-07T12:00:00Z", "bug"),
                event("2026-12-21T19:00:00Z", "fleet"),
                event("2026-12-21T20:00:00Z", "fleet"),
              ],
            },
          },
        ]),
        page([{ number: 21, timelineItems: { nodes: [] } }]),
      ]);
    });
    expect(times).toEqual({ 20: "2026-12-21T19:00:00Z" });
    // It reads, and never changes anything.
    expect(calls).toHaveLength(1);
    expect(calls[0].join(" ")).not.toMatch(/mutation|-X|--method/);
  });
});

describe("the fleet's settings", () => {
  it("adds no attribution, builds no preview and ignores the state", () => {
    expect(JSON.parse(read(".claude/settings.json")).attribution).toBe(false);
    expect(JSON.parse(read("vercel.json")).git.deploymentEnabled).toEqual({
      "fleet_*": false,
    });
    expect(read(".gitignore")).toContain("\n.fleet.json*\n");
  });
});
