// The fleet's review queue: what happens to a task once it has a pull request.
// It decides from the board, .fleet.json and the reviews; fleet.mjs does the
// work on GitHub and on this machine. docs/agentic-development.md says how a
// person uses it.

/** Where approved work is merged. Only a person merges it into `main`. */
export const fleetBranch = "agent_fleet";
/** The least the smoke eval's mean may be: the chat still answers. */
const evalBar = 0.5;
/** Fix sessions at once, and reviews at once. */
const atOnce = 3;
/** Reviews in a row that can't run, such as when the plan runs out. */
const failureLimit = 3;

export const verdicts = /** @type {const} */ ([
  "Approve",
  "Approve with comments",
  "Request changes",
  "Needs a person",
  "Incomplete",
]);

/**
 * @typedef {typeof verdicts[number]} Verdict
 * @typedef {import("./fleet.mjs").Row} Row
 * @typedef {import("./fleet.mjs").Fleet} Fleet
 * @typedef {import("./fleet.mjs").Entry} Entry
 * @typedef {Row & { entry: Entry, pull: NonNullable<Row["pull"]> }} Reviewed
 * @typedef {{ is: "queued" | "running" | "CI running" | "ready" | "approved" |
 *   "unchecked" | "fix" | "fixing" | "done" } |
 *   { is: "person", why: string }} Standing
 * @typedef {{ ok: boolean, log: string }} Check
 */

/**
 * The verdict on a review's last line. Anything else is incomplete, and so is
 * an approval that doesn't say all 4 reviewers finished.
 *
 * @param {string} review
 * @returns {Verdict}
 */
export function verdictOf(review) {
  const last = review.trimEnd().split("\n").at(-1) ?? "";
  const said = /^\*\*Verdict: (.+)\*\*$/.exec(last)?.[1];
  const verdict = verdicts.find((each) => each === said) ?? "Incomplete";
  if (/^### Private$/m.test(review)) return "Needs a person";
  return verdict.startsWith("Approve") &&
    !/\bfrom 4 of 4 reviewers\b/.test(review)
    ? "Incomplete"
    : verdict;
}

/**
 * The review in what the session printed. It throws when there is none, or
 * when a reviewer is missing, such as when the plan's limit is reached: that is
 * the queue's problem, not the pull request's. It also throws when someone
 * pushed before the session read the pull request, so it reviewed another
 * commit than `head`.
 *
 * @param {string} output
 * @param {string} head
 */
export function reviewIn(output, head) {
  const at = output.search(/^## Review of /m);
  if (at < 0 || verdictOf(output) === "Incomplete") {
    throw new Error(`It didn't finish. It said: ${output.slice(0, 500)}`);
  }
  if (!output.includes(`\nCommit: ${head}\n`)) {
    throw new Error(`The review isn't of ${head}.`);
  }
  return output.slice(at);
}

/**
 * What the pull request's comment says. The repository is public, so a review
 * with a `### Private` part, a hole in code that is already on `main`, gives
 * only its verdict.
 *
 * @param {string} review
 * @param {string} head
 */
export function commentOf(review, head) {
  const verdict = verdictOf(review);
  return /^### Private$/m.test(review)
    ? `## Review\n\nA person needs to look at this one. The details aren't posted here.\n\nCommit: ${head}\n\n**Verdict: ${verdict}**`
    : review.trim().endsWith(`**Verdict: ${verdict}**`)
      ? review.trim()
      : `${review.trim()}\n\n**Verdict: ${verdict}**`;
}

/** A line that names an AI as an author. */
const attribution =
  /^(\s*(co-authored-by:|claude-session:)|[\W_]*generated (with|by)\b[\W_]*claude\b)/i;

/**
 * A pull request's description without the attribution a cloud session adds at
 * its end, with the rule above it. Neither its settings nor its brief stop it.
 *
 * @param {string} body
 */
export function withoutAttribution(body) {
  const lines = body.trimEnd().split("\n");
  if (!attribution.test(lines.at(-1) ?? "")) return body;
  while (
    /^\s*(-{3,}\s*)?$/.test(lines.at(-1) ?? "x") ||
    attribution.test(lines.at(-1) ?? "")
  ) {
    lines.pop();
  }
  return lines.join("\n").trimEnd();
}

/**
 * The squash commit: the agent's own message, with the pull request's number,
 * and without any line that names an AI as an author.
 *
 * @param {string} message
 * @param {number} pull
 */
export function squashOf(message, pull) {
  const [subject, ...body] = message
    .split("\n")
    .filter((line) => !attribution.test(line));
  return { title: `${subject} (#${pull})`, body: body.join("\n").trim() };
}

/** @param {string} output what `pnpm eval` printed */
export function evalPassed(output) {
  const mean = /^Mean (\d\.\d+), SD /m.exec(output)?.[1];
  return mean !== undefined && Number(mean) >= evalBar;
}

/**
 * What the queue does with a task next. It comes from GitHub and .fleet.json
 * alone, so a queue that was stopped carries on where it was.
 *
 * @param {Row} row
 * @returns {Standing}
 */
export function standing({ state, busy, fixing, late, ci, pull, entry }) {
  const person = (/** @type {string} */ why) =>
    /** @type {const} */ ({ is: "person", why });
  if (state === "closed") return { is: "done" };
  if (state === "merged") {
    return pull?.baseRefName === fleetBranch &&
      entry &&
      entry.checked !== pull.number
      ? { is: "unchecked" }
      : { is: "done" };
  }
  if (state === "queued" || state === "running") return { is: state };
  if (state === "failed") return person("its agent opened no pull request");
  if (fixing) return { is: "fixing" };
  if (entry?.stuck && entry.stuck.head === pull?.headRefOid) {
    return person(entry.stuck.why);
  }
  const { fix, tries } = entry ?? {};
  if (tries && tries.head === pull?.headRefOid && tries.count >= failureLimit) {
    return person(`its ${tries.what} failed ${tries.count} times`);
  }
  // A stop before its process was saved: the session never ran.
  const again =
    fix && !fix.pid && fix.head === (pull?.headRefOid ?? entry?.reviewed);
  if (again) return { is: "fix" };
  if (state === "reverted") {
    if (!fix) return { is: "fix" };
    return person(
      fix.head === entry?.reviewed
        ? "it was reverted, and its fix opened no pull request"
        : "it was reverted after its one fix",
    );
  }
  if (!entry || !pull || pull.headRefName !== entry.branch) {
    return person("its pull request isn't from its agent's branch");
  }
  if (fix?.head === pull.headRefOid) {
    return person("its fix session pushed nothing");
  }
  if (pull.mergeable === "CONFLICTING") return person("it has conflicts");
  if (ci === "CI failed") {
    return entry.fix ? person("CI failed after its fix") : { is: "fix" };
  }
  if (ci !== "CI passed") {
    return late ? person("its CI hasn't finished") : { is: "CI running" };
  }
  if (busy) return { is: "running" };
  if (entry.reviewed !== pull.headRefOid) return { is: "ready" };
  switch (entry.verdict) {
    case "Approve":
    case "Approve with comments":
      return { is: "approved" };
    case "Request changes":
      return entry.fix
        ? person("the review of its fix requests changes")
        : { is: "fix" };
    case "Needs a person":
      return person("the review found something it can't decide");
    default:
      return person("its review is incomplete");
  }
}

/**
 * Finds which of the merged changes break the check, and leaves them out.
 * `test` checks the branch without the given changes. A first failure gets a
 * second try once `quiet` says no fix session is loading the machine.
 *
 * @template T
 * @param {T[]} batch oldest first
 * @param {{ test: (without: T[]) => Promise<Check>,
 *   quiet: () => Promise<unknown> }} options
 * @returns {Promise<{ out: T[], log: string }>} the changes to leave out, and
 *   the log of the check that failed
 */
export async function settle(batch, { test, quiet }) {
  let last = await test([]);
  if (last.ok) return { out: [], log: last.log };
  await quiet();
  last = await test([]);
  if (last.ok) return { out: [], log: last.log };
  const { log } = last;

  /** @type {T[]} */
  let out = [];
  /** @type {{ out: T[], log: string }} */
  const nothing = { out: [], log };
  for (const change of batch.toReversed()) {
    out = [...out, change];
    last = await test(out);
    if (last.ok) break;
  }
  if (!last.ok) {
    throw new Error(
      `The check fails even without this batch, or its changes can't be reverted. All of them stay in. Find out why, then run it again. The log: ${last.log}`,
    );
  }
  // What failed may have passed meanwhile, such as an outage at the model.
  if ((await test([])).ok) return nothing;
  // The last one out made it pass. The others may be innocent.
  const others = out.slice(0, -1);
  const culprit = out.slice(-1);
  if (!others.length) return { out, log };
  if ((await test(culprit)).ok) return { out: culprit, log };
  if (others.length > 1) {
    for (const change of others.toReversed()) {
      const without = out.filter((each) => each !== change);
      if ((await test(without)).ok) out = without;
    }
  }
  return { out, log };
}

/**
 * One round of the queue: check what was merged but not checked, review up to
 * `batch` pull requests, merge the approved ones, check the branch, and start
 * the fixes. Every step is saved before the next, so a second run repeats
 * nothing.
 *
 * @param {{ batch: number, look: () => Row[], load: () => Fleet,
 *   save: (fleet: Fleet) => void,
 *   clean: (row: Reviewed) => Promise<unknown>,
 *   review: (row: Reviewed) => Promise<string>,
 *   post: (row: Reviewed, comment: string) => Promise<unknown>,
 *   update: () => Promise<unknown>,
 *   merge: (row: Reviewed) => Promise<{ commit: string } | { why: string } | "moved">,
 *   history: () => Promise<{ commits: string[], reverted: string[] }>,
 *   test: (without: string[]) => Promise<Check>,
 *   publish: (without: string[]) => Promise<unknown>,
 *   fix: (row: Row & { entry: Entry }, saveFix: (fix: Entry["fix"]) => void)
 *     => Promise<unknown>,
 *   wait: () => Promise<unknown>, log?: (line: string) => void,
 *   local?: number, hold?: boolean }} options
 *   `clean` takes attribution out of the pull request's description.
 *   `update` creates the fleet branch, or brings it up to date with `main`.
 *   `test` checks the fleet branch without some of its commits, `publish`
 *   pushes the reverts of those, and `history` lists the branch's commits, oldest first,
 *   with those already reverted,
 *   and throws when the branch has a commit from no pull request. `local` is how many agents this machine may run, and
 *   `hold` waits for a full batch while other tasks are on their way.
 */
export async function mergeRound({
  batch,
  look,
  load,
  save,
  clean,
  review,
  post,
  update,
  merge,
  history,
  test,
  publish,
  fix,
  wait,
  log = console.log,
  local = atOnce,
  hold = false,
}) {
  const note = (
    /** @type {number} */ issue,
    /** @type {Partial<Entry>} */ change,
  ) => {
    const fleet = load();
    fleet[issue] = /** @type {Entry} */ ({ ...fleet[issue], ...change });
    save(fleet);
  };
  const at = (/** @type {Standing["is"]} */ is) =>
    /** @type {Reviewed[]} */ (look().filter((row) => standing(row).is === is));
  const undo = (
    /** @type {{ issue: number, pull: number }} */ { issue, pull },
    /** @type {string | undefined} */ failure,
  ) => {
    note(issue, {
      undone: [...(load()[issue]?.undone ?? []), pull],
      ...(failure && { failure }),
    });
    log(`Reverted: PR #${pull}, for #${issue}. ${failure ?? ""}`.trimEnd());
  };

  const said = (/** @type {unknown} */ error) =>
    error instanceof Error ? error.message : String(error);
  /** Counts what couldn't run, and gives it to a person the third time. */
  const failed = (
    /** @type {Reviewed} */ { job, pull },
    /** @type {"review" | "merge"} */ what,
  ) => {
    const head = pull.headRefOid;
    const last = load()[job.number]?.tries;
    const count = (last?.head === head ? last.count : 0) + 1;
    note(job.number, { tries: { head, count, what } });
  };

  const checkMerged = async () => {
    const merged = at("unchecked").map(({ job, pull }) => ({
      issue: job.number,
      pull: pull.number,
      commit: pull.mergeCommit?.oid ?? "",
    }));
    const { commits, reverted } = await history();
    // Settling takes them out newest first, and the board has them by issue.
    merged.sort(
      (a, b) => commits.indexOf(a.commit) - commits.indexOf(b.commit),
    );
    const left = merged.filter((each) => {
      // A stop between the push and the save left it reverted.
      if (!reverted.includes(each.commit)) return true;
      undo(each, undefined);
      return false;
    });
    if (!left.length) return;
    log(`Checking ${fleetBranch} with ${left.length} merged.`);
    const { out, log: failure } = await settle(left, {
      test: (without) => test(without.map(({ commit }) => commit)),
      quiet: async () => {
        log("The check failed. It runs once more when no fix is running.");
        while (look().some(({ fixing }) => fixing)) await wait();
      },
    });
    if (out.length) await publish(out.map(({ commit }) => commit));
    for (const each of left) {
      if (out.includes(each)) undo(each, failure);
      else note(each.issue, { checked: each.pull });
    }
    log(`${fleetBranch} is green.`);
  };

  await checkMerged();

  const ready = at("ready").slice(0, batch);
  let failures = 0;
  /** @type {Reviewed[]} */
  const unread = [];
  await Promise.all(
    Array.from({ length: atOnce }, async () => {
      while (ready.length && failures < failureLimit) {
        const row = /** @type {Reviewed} */ (ready.shift());
        const { job, pull } = row;
        try {
          await clean(row);
          const text = await review(row);
          await post(row, commentOf(text, pull.headRefOid));
          const verdict = verdictOf(text);
          note(job.number, {
            reviewed: pull.headRefOid,
            verdict,
          });
          failures = 0;
          log(`Reviewed: PR #${pull.number}, for #${job.number}: ${verdict}.`);
        } catch (error) {
          failures += 1;
          unread.push(row);
          log(`Not reviewed: PR #${pull.number}. ${said(error)}`);
        }
      }
    }),
  );
  if (failures >= failureLimit) {
    throw new Error(
      `Stopped: ${failureLimit} reviews in a row couldn't run. Find out why, then run it again.`,
    );
  }

  // Not before the stop above, which is no pull request's fault.
  for (const row of unread) failed(row, "review");

  const approved = at("approved").slice(0, batch);
  const coming = ["running", "CI running", "ready", "fix", "fixing"];
  const wanted =
    !hold ||
    approved.length === batch ||
    !look().some((row) => coming.includes(standing(row).is));
  if (approved.length && wanted) {
    // Reviews take a while, and someone may have pushed to the branch.
    await history();
    await update();
  }
  for (const row of wanted ? approved : []) {
    const { job, pull } = row;
    const result = await merge(row).catch((error) => {
      failed(row, "merge");
      return { why: said(error), again: true };
    });
    if (result === "moved") {
      log(`Not merged: PR #${pull.number} has new commits to review.`);
    } else if ("why" in result) {
      if (!("again" in result)) {
        note(job.number, { stuck: { head: pull.headRefOid, why: result.why } });
      }
      log(`Not merged: PR #${pull.number}, ${result.why}.`);
    } else {
      log(`Merged: PR #${pull.number}, for #${job.number}.`);
    }
  }
  if (approved.length && wanted) await checkMerged();

  const rows = look();
  const fixing = rows.filter((row) => row.fixing).length;
  const busy = rows.filter((row) => row.busy && row.entry?.lane === "local");
  // Always room for one, or a full local lane would hold up every fix.
  const free = Math.max(1, Math.min(atOnce, local - busy.length)) - fixing;
  for (const row of at("fix").slice(0, Math.max(0, free))) {
    const issue = row.job.number;
    try {
      // Saved before it starts, so a task never gets a second fix.
      await fix(row, (entry) => note(issue, { fix: entry }));
      log(`Fixing: #${issue}.`);
    } catch (error) {
      const why = "its fix session didn't start";
      note(issue, { stuck: { head: row.pull?.headRefOid, why } });
      log(`The fix for #${issue} didn't start. ${said(error)}`);
    }
  }
}

/** Nothing is left that the fleet can do by itself. @param {Row[]} rows */
export const finished = (rows) =>
  rows.every((row) => ["done", "person"].includes(standing(row).is));

/** @param {number[]} times in milliseconds, at least one */
const spread = (times) => {
  const sorted = times.toSorted((a, b) => a - b);
  const half = sorted.length / 2;
  const median =
    (sorted[Math.ceil(half) - 1] + sorted[Math.floor(half + 1) - 1]) / 2;
  const slow = sorted[Math.ceil(sorted.length * 0.9) - 1];
  const minutes = (/** @type {number} */ time) => Math.round(time / 60_000);
  return `median ${minutes(median)}m, 90th percentile ${minutes(slow)}m`;
};

/**
 * How the fleet's tasks went, over every run, and what is left for a person. A revert counts as a merge
 * of its own, since the task's fix is merged again.
 *
 * @param {Row[]} rows
 * @param {Record<number, string>} briefs when each issue got the fleet label
 */
export function report(rows, briefs) {
  const merged = rows.flatMap(({ state, job, entry, pull }) =>
    state === "merged" && pull?.mergedAt
      ? [{ entry, brief: briefs[job.number], at: Date.parse(pull.mergedAt) }]
      : [],
  );
  const from = (/** @type {(string | undefined)[]} */ starts) => {
    const times = merged.flatMap(({ at }, index) => {
      const start = starts[index];
      return start ? [at - Date.parse(start)] : [];
    });
    const without = merged.length - times.length;
    return [
      times.length ? spread(times) : "not known",
      ...(without ? [`${without} with no recorded start left out`] : []),
    ].join("; ");
  };
  const ends = merged.map(({ at }) => at);
  const span = Math.max(...ends) - Math.min(...ends);
  const length = Math.round(span / 60_000);
  const lanes = ["local", "cloud"].map(
    (lane) =>
      `${merged.filter(({ entry }) => entry?.lane === lane).length} ${lane}`,
  );
  const reverts = rows.flatMap(({ entry }) => entry?.undone ?? []).length;
  const merges = merged.length + reverts;
  const people = rows.flatMap((row) => {
    const now = standing(row);
    return now.is === "person" ? [{ row, why: now.why }] : [];
  });
  const other = rows.length - merged.length - people.length;
  return [
    "Report",
    `Merged: ${merged.length} of ${rows.length} (${lanes.join(", ")})`,
    ...(merged.length
      ? [
          `First merge to last: ${
            span
              ? `${Math.floor(length / 60)}h ${length % 60}m, ${((merged.length * 3_600_000) / span).toFixed(1)} an hour`
              : "no time between merges yet, so no hourly rate"
          }`,
          `Brief to merge: ${from(merged.map(({ brief }) => brief))}`,
          `Agent's start to merge: ${from(merged.map(({ entry }) => entry?.startedAt))}`,
        ]
      : ["Nothing is merged, so there are no times to report."]),
    ...(merges
      ? [
          `Reverted: ${reverts} of ${merges} merges (${Math.round((reverts / merges) * 100)}%)`,
        ]
      : []),
    `Had a fix session: ${rows.filter(({ entry }) => entry?.fix).length}`,
    `Closed, queued or still going: ${other}`,
    `For a person: ${people.length}`,
    ...people.map(
      ({ row: { job, pull, entry }, why }) =>
        `  #${job.number}${pull ? `, PR #${pull.number}` : ""}: ${why}.${entry?.undone && !pull ? " Its issue will close with the final merge, so reopen it." : ""}`,
    ),
  ].join("\n");
}
