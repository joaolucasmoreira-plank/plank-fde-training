import path from "node:path";

import { describe, expect, it } from "vitest";

import { board, fixBrief, parseFleet, print, reviewPrompt } from "./fleet.mjs";
import {
  commentOf,
  evalPassed,
  finished,
  fleetBranch,
  mergeRound,
  report,
  reviewIn,
  settle,
  squashOf,
  standing,
  verdictOf,
} from "./fleet-merge.mjs";

// The queue decides alone what is merged, so these run it against a stand-in
// for GitHub and the checks, and stop it at every step to see it carry on.

type Round = Parameters<typeof mergeRound>[0];
type Fleet = ReturnType<Round["load"]>;
type Entry = Fleet[string];
type Pull = Parameters<typeof board>[1][number];

const review = (verdict: string, body = "No findings.", reviewers = 4) =>
  `## Review of PR #1: Task\n\nCommit: ${head}\n\n${body}\n\n0 findings from ${reviewers} of 4 reviewers; 0 duplicates merged; 0 dropped after checking the code.\n\n**Verdict: ${verdict}**\n`;
const head = "a".repeat(40);
const secret = review(
  "Needs a person",
  "### Private\n- `src/a.ts:1`: anyone can read every request.",
);

describe("verdictOf", () => {
  it.each([
    "Approve",
    "Approve with comments",
    "Request changes",
    "Needs a person",
    "Incomplete",
  ])("reads %s from the last line", (verdict) => {
    expect(verdictOf(review(verdict))).toBe(verdict);
  });

  it.each([
    ["no verdict", "## Review of PR #1\n\nLooks good."],
    ["an unknown verdict", review("Ship it")],
    ["words after it", `${review("Approve")}\nThanks!`],
    ["a verdict only quoted", `**Verdict: Approve**\n\nis what it asks for`],
    ["a missing reviewer", review("Approve", "No findings.", 3)],
    ["nothing", ""],
  ])("never approves with %s", (_, text) => {
    expect(verdictOf(text)).toBe("Incomplete");
  });

  it("gives a held back finding to a person, whatever it says", () => {
    expect(verdictOf(secret.replace("Needs a person", "Approve"))).toBe(
      "Needs a person",
    );
  });
});

describe("reviewIn", () => {
  it("leaves out what the session says before the review", () => {
    const said = `Done.\n\n${review("Approve")}`;
    expect(reviewIn(said, head)).toBe(review("Approve"));
  });

  it("refuses an answer where a reviewer is missing", () => {
    expect(() => reviewIn("You've hit your limit", head)).toThrow("your limit");
    expect(() => reviewIn(review("Incomplete", "", 0), head)).toThrow(
      "didn't finish",
    );
    expect(() => reviewIn(review("Approve", "", 3), head)).toThrow(
      "didn't finish",
    );
  });

  it("refuses the review of another commit", () => {
    expect(() => reviewIn(review("Approve"), "b".repeat(40))).toThrow(
      "isn't of",
    );
  });
});

describe("commentOf", () => {
  it("posts the review, its verdict and the commit", () => {
    expect(commentOf(review("Approve"), head)).toBe(review("Approve").trim());
    expect(commentOf("## Review of PR #1", head)).toContain(
      "**Verdict: Incomplete**",
    );
  });

  it("never posts a held back finding", () => {
    const comment = commentOf(secret, head);
    expect(comment).toContain("**Verdict: Needs a person**");
    expect(comment).not.toContain("src/a.ts");
    expect(comment).not.toContain("anyone can read");
  });
});

describe("squashOf", () => {
  it("keeps the agent's message, without attribution", () => {
    const message =
      "Pin the actions\n\nThey could move.\n\nCloses #20\n\nCo-Authored-By: Claude <a@b.c>\n🤖 Generated with [Claude Code](https://claude.ai/code)\nClaude-Session: https://claude.ai/code/session_1";
    expect(squashOf(message, 250)).toEqual({
      title: "Pin the actions (#250)",
      body: "They could move.\n\nCloses #20",
    });
  });
});

describe("evalPassed", () => {
  it("needs a mean of 0.5", () => {
    const said = (mean: string) =>
      `| a | answer |\n\nMean ${mean}, SD 0.10 over 10 scored answers\n`;
    expect(evalPassed(said("0.50"))).toBe(true);
    expect(evalPassed(said("0.49"))).toBe(false);
    expect(evalPassed("API error")).toBe(false);
  });
});

describe("settle", () => {
  /** Checks that fail while a bad change is in, or on the first `flaky`. */
  const run = async (batch: string[], bad: string[], flaky = 0) => {
    const checks: string[][] = [];
    let quiet = 0;
    const result = await settle(batch, {
      test: async (without) => {
        checks.push(without);
        const left = [...batch, "main"].filter(
          (each) => !without.includes(each),
        );
        const ok =
          checks.length > flaky && !left.some((each) => bad.includes(each));
        return { ok, log: `check-${checks.length}.log` };
      },
      quiet: async () => {
        quiet += 1;
      },
    }).then(
      ({ out }) => out.toSorted(),
      (error: Error) => error.message,
    );
    return { result, checks: checks.length, quiet };
  };

  it("keeps a green batch after one check", async () => {
    expect(await run(["a", "b"], [])).toEqual({
      result: [],
      checks: 1,
      quiet: 0,
    });
  });

  it("reverts nothing when the second check passes", async () => {
    expect(await run(["a", "b"], [], 1)).toEqual({
      result: [],
      checks: 2,
      quiet: 1,
    });
  });

  it.each([
    ["the newest", ["c"]],
    ["the oldest, and puts the others back", ["a"]],
    ["two, and puts the one between them back", ["a", "c"]],
    ["all of them", ["a", "b", "c"]],
  ])("leaves out %s", async (_, bad) => {
    expect((await run(["a", "b", "c"], bad)).result).toEqual(bad);
  });

  it("reverts nothing when an outage ends during the search", async () => {
    expect((await run(["a", "b"], [], 2)).result).toEqual([]);
  });

  it("stops when the batch isn't the cause", async () => {
    expect((await run(["a", "b"], ["main"])).result).toContain(
      "fails even without this batch",
    );
  });
});

const start = Date.parse("2026-12-21T12:00:00Z");
const uuid = "3f0e8a52-6f0b-4c1e-9a59-0d8f5a1f2b3c";
const sha = (text: string) =>
  Buffer.from(text).toString("hex").padEnd(40, "0").slice(0, 40);

/** GitHub, the checks and .fleet.json in memory, for some tasks. */
function world(
  tasks: number[],
  {
    verdict = () => "Approve",
    breaks = [],
    fixes = "push",
  }: {
    /** The verdict on a task's head, the `turn`-th it had. */
    verdict?: (task: number, turn: number) => string;
    /** Tasks whose first change breaks the check. */
    breaks?: number[];
    /** What a fix session does before it ends. */
    fixes?: "push" | "nothing";
  } = {},
) {
  let state: Fleet = {};
  const pulls: Pull[] = [];
  const turns = new Map<number, number>();
  const comments: string[] = [];
  const onBranch: string[] = [];
  const reverts: string[] = [];
  const log: string[] = [];
  const reviews: number[] = [];
  let processes = "";
  let clock = start;

  const open = (task: number) => {
    const turn = turns.get(task) ?? 1;
    pulls.push({
      number: pulls.length + 100,
      state: "OPEN",
      headRefName: `fleet_${task}_x`,
      headRefOid: sha(`${task}.${turn}`),
      baseRefName: "main",
      isCrossRepository: false,
      body: `Closes #${task}.`,
      createdAt: new Date(start).toISOString(),
      updatedAt: new Date(start).toISOString(),
      statusCheckRollup: [{ state: "SUCCESS" }],
    });
  };
  for (const task of tasks) {
    state[task] = {
      lane: "cloud",
      branch: `fleet_${task}_x`,
      startedAt: new Date(start).toISOString(),
      session: "session_1",
    };
    open(task);
  }
  const look = () =>
    board(
      tasks.map((number) => ({
        number,
        title: `Task ${number}`,
        body: "",
        state: "OPEN",
      })),
      pulls,
      state,
      processes,
      clock,
    );
  const taskOf = (commit: string) =>
    Buffer.from(commit, "hex").toString().replaceAll("\0", "").slice(1);

  const work: Omit<Round, "batch"> = {
    look,
    load: () => structuredClone(state),
    save: (next) => {
      state = parseFleet(JSON.stringify(next));
    },
    review: async ({ job }) => {
      reviews.push(job.number);
      return review(verdict(job.number, turns.get(job.number) ?? 1));
    },
    post: async ({ pull }, comment) => {
      comments.push(`${pull.number} ${/Verdict: (.*)\*\*/.exec(comment)?.[1]}`);
    },
    update: async () => {},
    merge: async ({ pull }) => {
      const own = pulls.find(({ number }) => number === pull.number)!;
      // Nothing is merged without its comment, and only as it was reviewed.
      expect(comments.join()).toContain(`${pull.number} Approve`);
      expect(own.headRefOid).toBe(pull.headRefOid);
      const task = pull.headRefName.split("_")[1];
      const commit = sha(`m${task}.${turns.get(Number(task)) ?? 1}`);
      Object.assign(own, {
        state: "MERGED",
        baseRefName: fleetBranch,
        mergeCommit: { oid: commit },
      });
      onBranch.push(commit);
      return { commit };
    },
    history: async () => ({ commits: onBranch, reverted: reverts }),
    test: async (without) => {
      const broken = onBranch.filter(
        (commit) =>
          !without.includes(commit) &&
          !reverts.includes(commit) &&
          breaks.some((task) => taskOf(commit) === `${task}.1`),
      );
      return { ok: !broken.length, log: "/checks/1.log" };
    },
    publish: async (without) => {
      reverts.push(...without);
    },
    fix: async ({ job, entry, pull }, saveFix) => {
      saveFix({
        session: uuid,
        startedAt: new Date(clock).toISOString(),
        head: pull?.headRefOid ?? entry.reviewed,
        pid: 1,
      });
      if (fixes === "nothing") return;
      const turn = (turns.get(job.number) ?? 1) + 1;
      turns.set(job.number, turn);
      if (pull) {
        const own = pulls.find(({ number }) => number === pull.number)!;
        own.headRefOid = sha(`${job.number}.${turn}`);
      } else open(job.number);
    },
    wait: async () => {
      processes = "";
      clock += 60_000;
    },
    log: (line) => log.push(line),
  };
  const round = (options: Partial<Round> = {}) =>
    mergeRound({ batch: 6, ...work, ...options });
  return {
    ...{ round, look, comments, pulls, reverts, log, reviews, work },
    fleet: () => state,
    live: (session: string) => {
      processes = session;
    },
    standings: () => look().map((row) => standing(row)),
  };
}

const done = { is: "done" };

describe("mergeRound", () => {
  it("reviews, comments on, merges and checks the ready ones", async () => {
    const { round, comments, standings, fleet } = world([1, 2]);
    await round();
    expect(comments.toSorted()).toEqual(["100 Approve", "101 Approve"]);
    expect(standings()).toEqual([done, done]);
    expect(fleet()[1]).toMatchObject({
      reviewed: sha("1.1"),
      verdict: "Approve",
      checked: 100,
    });
  });

  it("takes one batch at a time, and nothing twice", async () => {
    const { round, reviews, standings } = world([1, 2, 3]);
    await round({ batch: 2 });
    expect(reviews.toSorted()).toEqual([1, 2]);
    expect(standings()).toEqual([done, done, { is: "ready" }]);
    await round({ batch: 2 });
    await round({ batch: 2 });
    expect(reviews.toSorted()).toEqual([1, 2, 3]);
  });

  it("waits for CI, and leaves forks and other branches alone", async () => {
    const { round, pulls, reviews, standings } = world([1, 2, 3]);
    pulls[0].statusCheckRollup = [{ status: "IN_PROGRESS" }];
    pulls[1].isCrossRepository = true;
    pulls[2].headRefName = "someone_else";
    await round();
    expect(reviews).toEqual([]);
    expect(standings()[0]).toEqual({ is: "CI running" });
    expect(standings()[2]).toMatchObject({ is: "person" });
  });

  it("gives a rejected change one fix, then reviews and merges it", async () => {
    const { round, comments, standings } = world([1], {
      verdict: (_, turn) => (turn === 1 ? "Request changes" : "Approve"),
    });
    await round();
    expect(standings()).toEqual([{ is: "ready" }]);
    await round();
    expect(comments).toEqual(["100 Request changes", "100 Approve"]);
    expect(standings()).toEqual([done]);
  });

  it("gives it to a person after a second rejection", async () => {
    const { round, standings, look } = world([1], {
      verdict: () => "Request changes",
    });
    await round();
    await round();
    await round();
    expect(standings()).toEqual([
      { is: "person", why: "the review of its fix requests changes" },
    ]);
    expect(finished(look())).toBe(true);
    expect(print(look())).toContain("PR #100, needs a person");
    expect(report(look())).toContain(
      "#1, PR #100: the review of its fix requests changes.",
    );
  });

  it.each(["Needs a person", "Incomplete"])(
    "neither merges nor fixes %s",
    async (verdict) => {
      const { round, standings, fleet } = world([1], {
        verdict: () => verdict,
      });
      await round();
      expect(standings()[0].is).toBe("person");
      expect(fleet()[1].fix).toBeUndefined();
    },
  );

  it("reviews again what a person pushes", async () => {
    const { round, pulls, standings } = world([1], {
      verdict: () => "Needs a person",
    });
    await round();
    pulls[0].headRefOid = sha("new");
    expect(standings()).toEqual([{ is: "ready" }]);
  });

  it("gives a person a fix that pushed nothing", async () => {
    const { round, standings } = world([1], {
      verdict: () => "Request changes",
      fixes: "nothing",
    });
    await round();
    expect(standings()[0]).toMatchObject({
      why: "its fix session pushed nothing",
    });
  });

  it("fixes a failed CI once", async () => {
    const { round, pulls, reviews, standings } = world([1]);
    pulls[0].statusCheckRollup = [{ state: "FAILURE" }];
    await round();
    expect(reviews).toEqual([]);
    expect(standings()[0]).toMatchObject({ why: "CI failed after its fix" });
  });

  it("starts at most 3 fixes at once", async () => {
    const { round, live, standings } = world([1, 2, 3, 4, 5], {
      verdict: () => "Request changes",
      fixes: "nothing",
    });
    await round();
    live(uuid);
    await round();
    expect(standings().filter(({ is }) => is === "fixing")).toHaveLength(3);
    expect(standings().filter(({ is }) => is === "fix")).toHaveLength(2);
  });

  it("reverts what breaks the check, and merges its fix", async () => {
    const { round, reverts, standings, pulls, fleet } = world([1, 2, 3], {
      breaks: [2],
    });
    await round();
    expect(reverts).toEqual([sha("m2.1")]);
    expect(fleet()[2]).toMatchObject({
      undone: [101],
      failure: "/checks/1.log",
    });
    expect(standings()).toEqual([done, { is: "ready" }, done]);
    expect(pulls).toHaveLength(4);
    await round();
    expect(standings()).toEqual([done, done, done]);
    expect(fleet()[2].checked).toBe(103);
  });

  it("gives a reverted change with no new pull request to a person", async () => {
    const { round, standings, look } = world([1], {
      breaks: [1],
      fixes: "nothing",
    });
    await round();
    expect(standings()[0]).toMatchObject({ is: "person" });
    expect(report(look())).toContain("reopen it");
  });

  it("stops after 3 reviews that can't run, and keeps the rest", async () => {
    const { round, comments, standings } = world([1, 2, 3, 4, 5]);
    await expect(
      round({ review: () => Promise.reject(new Error("Limit reached")) }),
    ).rejects.toThrow("3 reviews in a row");
    expect(comments).toEqual([]);
    await round();
    expect(standings()).toEqual([done, done, done, done, done]);
  });

  it("gives a person what GitHub can't merge, and skips a new push", async () => {
    const { round, standings } = world([1, 2]);
    await round({
      merge: async ({ job }) =>
        job.number === 1 ? { why: "GitHub can't merge it cleanly" } : "moved",
    });
    expect(standings()).toEqual([
      { is: "person", why: "GitHub can't merge it cleanly" },
      { is: "approved" },
    ]);
  });

  it("gives a review or a merge that keeps failing to a person", async () => {
    const fail = () => Promise.reject(new Error("Timed out"));
    for (const what of ["review", "merge"]) {
      const { round, standings, pulls } = world([1]);
      for (let turn = 0; turn < 3; turn += 1) await round({ [what]: fail });
      expect(standings()).toEqual([
        { is: "person", why: `its ${what} failed 3 times` },
      ]);
      pulls[0].headRefOid = sha("new");
      expect(standings()).toEqual([{ is: "ready" }]);
    }
  });

  it("merges the others when one merge fails", async () => {
    const { round, work, standings } = world([1, 2]);
    await round({
      merge: (row) =>
        row.job.number === 1
          ? Promise.reject(new Error("HTTP 502"))
          : work.merge(row),
    });
    expect(standings()).toEqual([{ is: "approved" }, done]);
  });

  it("holds a small batch while other tasks are on their way", async () => {
    const { round, pulls, standings } = world([1, 2]);
    pulls[1].statusCheckRollup = [{ status: "IN_PROGRESS" }];
    await round({ hold: true });
    expect(standings()[0]).toEqual({ is: "approved" });
    pulls[1].statusCheckRollup = [{ state: "SUCCESS" }];
    await round({ hold: true });
    expect(standings()).toEqual([done, done]);
  });

  it("starts one fix when the local slots are taken", async () => {
    const { round, standings } = world([1, 2, 3], {
      verdict: () => "Request changes",
      fixes: "nothing",
    });
    await round({ local: 0 });
    expect(standings().filter(({ is }) => is === "fix")).toHaveLength(2);
  });

  it("starts a fix again when it stopped before its session", async () => {
    const { round, fleet, standings, work } = world([1], {
      verdict: () => "Request changes",
    });
    await expect(
      round({
        fix: async ({ pull }, saveFix) => {
          saveFix({
            session: uuid,
            startedAt: new Date(start - 3_600_000).toISOString(),
            head: pull?.headRefOid,
          });
          throw new Error("^C");
        },
        // The stop comes before the failure is saved.
        save: (next) => {
          if (next[1].stuck) throw new Error("^C");
          work.save(next);
        },
      }),
    ).rejects.toThrow("^C");
    expect(fleet()[1].fix?.pid).toBeUndefined();
    expect(standings()).toEqual([{ is: "fix" }]);
  });

  const stop = () => Promise.reject(new Error("^C"));

  it("checks a batch that was merged but not checked", async () => {
    const { round, standings, reviews } = world([1, 2], { breaks: [1] });
    await expect(round({ test: stop })).rejects.toThrow("^C");
    expect(standings()).toEqual([{ is: "unchecked" }, { is: "unchecked" }]);
    await round();
    await round();
    expect(standings()).toEqual([done, done]);
    // Task 1 was reverted, fixed and reviewed again, and task 2 only once.
    expect(reviews.toSorted()).toEqual([1, 1, 2]);
  });

  it("knows a revert that was pushed but not saved", async () => {
    const { round, work, fleet, standings } = world([1, 2], { breaks: [1] });
    await expect(
      round({
        publish: async (without) => {
          await work.publish(without);
          await stop();
        },
      }),
    ).rejects.toThrow("^C");
    expect(fleet()[1].undone).toBeUndefined();
    await round();
    expect(fleet()[1].undone).toEqual([100]);
    await round();
    expect(standings()).toEqual([done, done]);
  });

  it("reverts in the order of the merges, not of the issues", async () => {
    const { round, work, pulls } = world([1, 2]);
    for (const [at, commit] of [sha("m1.1"), sha("m2.1")].entries()) {
      Object.assign(pulls[at], {
        ...{ state: "MERGED", baseRefName: fleetBranch },
        mergeCommit: { oid: commit },
      });
    }
    const tried: string[][] = [];
    await expect(
      round({
        history: async () => ({
          commits: [sha("m2.1"), sha("m1.1")],
          reverted: [],
        }),
        test: async (without) => {
          tried.push(without);
          return { ...(await work.test(without)), ok: false };
        },
      }),
    ).rejects.toThrow("fails even without");
    expect(tried).toContainEqual([sha("m1.1")]);
    expect(tried).not.toContainEqual([sha("m2.1")]);
  });

  it("merges nothing into a branch with a commit nobody reviewed", async () => {
    const { round, standings } = world([1]);
    let looks = 0;
    await expect(
      round({
        history: async () => {
          looks += 1;
          // It was pushed while the review ran.
          if (looks > 1) throw new Error("came from no pull request");
          return { commits: [], reverted: [] };
        },
      }),
    ).rejects.toThrow("no pull request");
    expect(standings()).toEqual([{ is: "approved" }]);
  });

  it("merges what was approved before a stop, without a second review", async () => {
    const { round, reviews, standings } = world([1]);
    await expect(round({ update: stop })).rejects.toThrow("^C");
    await round();
    expect(reviews).toEqual([1]);
    expect(standings()).toEqual([done]);
  });
});

it("gives a review the skill and its 4 reviewers", () => {
  const args = reviewPrompt(path.join(import.meta.dirname, ".."), 250);
  expect(args[1]).toContain("Review `250`.");
  expect(args[1]).toContain("**Verdict: <verdict>**");
  const agents = JSON.parse(args[3]);
  expect(Object.keys(agents)).toHaveLength(4);
  for (const name of Object.keys(agents)) {
    expect(args[1]).toContain(name);
    expect(agents[name]).toMatchObject({
      description: expect.stringMatching(/./),
      tools: ["Read", "Grep", "Glob", "Bash"],
      model: "sonnet",
    });
  }
});

describe("fixBrief", () => {
  const job = { number: 7, title: "Task", body: "Linear: WB-3", state: "OPEN" };
  const options = { branch: "fleet_7_x", repo: "me/repo", session: uuid };

  it("gives the review, and never asks to merge", () => {
    const text = fixBrief(job, { ...options, pull: 9, problem: "THE REVIEW" });
    expect(text).toContain("Pull request #9 is open");
    expect(text).toContain(`Claude Code: ${uuid}`);
    expect(text).toContain("Never merge");
    expect(text).toContain("Change only the files");
    expect(text.endsWith("THE REVIEW")).toBe(true);
  });

  it("asks for a new pull request after a revert", () => {
    const text = fixBrief(job, { ...options, problem: "the log" });
    expect(text).toContain("needs a new pull request");
    expect(text).toContain("Closes WB-3. Closes #7.");
  });
});

it("keeps the queue's fields in .fleet.json, and refuses others", () => {
  const entry: Entry = {
    lane: "cloud",
    branch: "fleet_7_x",
    startedAt: new Date(start).toISOString(),
    reviewed: head,
    verdict: "Request changes",
    undone: [9],
    checked: 10,
    fix: { session: uuid, startedAt: new Date(start).toISOString(), head },
  };
  expect(parseFleet(JSON.stringify({ 7: entry }))).toEqual({ 7: entry });
  expect(() =>
    parseFleet(JSON.stringify({ 7: { ...entry, verdict: "LGTM" } })),
  ).toThrow();
});
