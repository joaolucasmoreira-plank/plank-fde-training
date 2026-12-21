// Files the fleet's tasks, docs/fleet-tasks.md, as GitHub issues labeled
// `fleet`, one a task: `node scripts/fleet.mjs file docs/fleet-tasks.md`. Add
// --dry-run to see what it would do. Run it again after a failure or an edit:
// it leaves alone every issue that already matches its task.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

export const fleetSize = 50;
export const label = "fleet";
const fields = [
  "Goal",
  "Acceptance criteria",
  "Constraints",
  "Related code and docs",
  "Test",
];
// More issues than the repository has: past it, a task's issue could be missed.
const issueLimit = 1000;

/**
 * @typedef {{ title: string, issue: number | "new" | undefined, body: string,
 *   fields: { name: string, text: string }[], changes: string[] }} Task
 * @typedef {{ number: number, title: string, body: string, state: string,
 *   labels: { name: string }[] }} Issue
 */

/**
 * The document's tasks, one per `##` section, as written: `problems` says what
 * is wrong with them.
 *
 * @param {string} document
 * @returns {Task[]}
 */
export function tasksIn(document) {
  const [, ...sections] = document.replaceAll("\r\n", "\n").split(/^## /m);
  return sections.map((section) => {
    const [head, ...parts] = section.split(/^### /m);
    const [title, ...lines] = head.trim().split("\n");
    const [, issue, linear] =
      /^Issue: (new|#\d+)(?: · Linear: (WB-\d+))?$/.exec(
        lines.join("\n").trim(),
      ) ?? [];
    const taskFields = parts.map((part) => {
      const [name, ...text] = part.split("\n");
      return { name: name.trim(), text: text.join("\n").trim() };
    });
    const related = taskFields.find(({ name }) => name === fields[3])?.text;
    // A second line would leave files out of the check for shared ones.
    const [changes, ...others] = related?.match(/^Changes:.*$/gm) ?? [];
    const files = /^Changes: (`[^`\s]+`(?:, `[^`\s]+`)*)$/.exec(
      others.length ? "" : (changes ?? ""),
    )?.[1];
    return {
      title: title.trim(),
      issue: issue === "new" || !issue ? issue : Number(issue.slice(1)),
      fields: taskFields,
      changes: files?.split(", ").map((file) => file.slice(1, -1)) ?? [],
      body: [
        ...(linear ? [`Linear: ${linear}`] : []),
        ...taskFields.map(({ name, text }) => `### ${name}\n\n${text}`),
      ].join("\n\n"),
    };
  });
}

/**
 * Whether a path is written the one way the check for shared files compares:
 * from the repository's root, with no `./`, `..` or backslash.
 *
 * @param {string} file
 */
const plain = (file) =>
  path.posix.normalize(file) === file && !/^\/|^\.\.|\/$|\\/.test(file);

/** @param {string[]} values */
const repeated = (values) =>
  new Set(values.filter((value, at) => values.indexOf(value) !== at));

/**
 * What stops the tasks from going to a fleet, a line each; none when they're
 * ready.
 *
 * @param {Task[]} tasks
 */
export function problems(tasks) {
  const found = tasks.flatMap((task) => {
    const names = task.fields.map(({ name }) => name).join(", ");
    const empty = task.fields.filter(({ text }) => !text);
    const test = task.fields.find(({ name }) => name === "Test")?.text ?? "";
    return [
      ...(task.issue
        ? []
        : ["needs an `Issue: #<number>` or `Issue: new` line"]),
      ...(names === fields.join(", ")
        ? []
        : [`needs the fields ${fields.join(", ")}, in that order`]),
      ...empty.map(({ name }) => `has an empty ${name}`),
      ...(task.changes.length
        ? []
        : ["needs one `Changes:` line with each file in backticks"]),
      ...task.changes
        .filter((file) => !plain(file))
        .map((file) => `needs \`${file}\` as a plain path from the root`),
      ...(task.changes.some(
        (file) => /\.test\.tsx?$/.test(file) && test.includes(`\`${file}\``),
      )
        ? []
        : ["names no test file from its `Changes:` line in Test"]),
    ].map((problem) => `"${task.title}" ${problem}.`);
  });

  if (tasks.length !== fleetSize) {
    found.push(`There are ${tasks.length} tasks, not ${fleetSize}.`);
  }
  for (const title of repeated(tasks.map((task) => task.title))) {
    found.push(`More than one task is called "${title}".`);
  }
  for (const issue of repeated(tasks.map((task) => String(task.issue)))) {
    if (/^\d+$/.test(issue)) found.push(`More than one task is #${issue}.`);
  }
  for (const file of repeated(tasks.flatMap((task) => task.changes))) {
    const titles = tasks
      .filter((task) => task.changes.includes(file))
      .map((task) => `"${task.title}"`);
    found.push(`\`${file}\` is changed by ${titles.join(" and ")}.`);
  }
  return found;
}

/** @param {Issue} issue */
const labeled = (issue) => issue.labels.some(({ name }) => name === label);

/**
 * Each task with the issue it updates, or none when it needs a new one. A new
 * task is matched by its exact title and the label, so a second run finds the
 * issue the first one created, and never takes over one a stranger opened with
 * that title. Throws, naming each problem, before anything changes.
 *
 * @param {Task[]} tasks
 * @param {Issue[]} issues every issue of the repository, open or closed
 */
export function match(tasks, issues) {
  const found = problems(tasks);
  const matched = tasks.map((task) => {
    const same = issues.filter((issue) =>
      task.issue === "new"
        ? issue.title === task.title && labeled(issue)
        : issue.number === task.issue,
    );
    if (same.length > 1) {
      found.push(`More than one issue is called "${task.title}".`);
    }
    if (task.issue !== "new" && task.issue && !same.length) {
      found.push(`"${task.title}" is #${task.issue}, which doesn't exist.`);
    }
    if (same[0]?.state === "CLOSED") {
      found.push(`"${task.title}" is #${same[0].number}, which is closed.`);
    }
    return { task, issue: same[0] };
  });

  const ours = matched.map(({ issue }) => issue?.number);
  for (const number of repeated(ours.filter(Boolean).map(String))) {
    if (!tasks.some((task) => String(task.issue) === number)) continue;
    found.push(`More than one task matches #${number}.`);
  }
  for (const issue of issues) {
    if (
      issue.state === "OPEN" &&
      labeled(issue) &&
      !ours.includes(issue.number)
    ) {
      found.push(`#${issue.number} is labeled ${label} but isn't a task.`);
    }
  }
  if (found.length) {
    throw new Error(`Nothing was filed.\n${[...new Set(found)].join("\n")}`);
  }
  return matched;
}

/**
 * Creates or updates one issue per task. It stops at the first call GitHub
 * refuses and undoes nothing: a second run carries on.
 *
 * @param {string} document
 * @param {{ gh: (args: string[], input?: string) => string,
 *   dryRun?: boolean, log?: (line: string) => void }} options
 */
export function file(document, { gh, dryRun = false, log = console.log }) {
  /** @type {Issue[]} */
  const issues = JSON.parse(
    gh([
      ...["issue", "list", "--state", "all", "--limit", String(issueLimit)],
      ...["--json", "number,title,body,state,labels"],
    ]),
  );
  if (issues.length >= issueLimit) {
    throw new Error(`Nothing was filed. Raise the limit of ${issueLimit}.`);
  }
  const matched = match(tasksIn(document), issues);

  if (!dryRun) {
    // --force updates the label when it exists, instead of failing.
    gh([
      ...["label", "create", label, "--force", "--color", "5319E7"],
      ...["--description", "A task of docs/fleet-tasks.md"],
    ]);
  }
  let done = 0;
  for (const { task, issue } of matched) {
    const name = issue ? `#${issue.number} ${task.title}` : task.title;
    const same =
      issue?.title === task.title &&
      issue.body.replaceAll("\r\n", "\n").trim() === task.body &&
      labeled(issue);
    const verb = !issue ? "create" : same ? "keep" : "update";
    if (!dryRun && verb !== "keep") {
      const text = ["--title", task.title, "--body-file", "-"];
      try {
        gh(
          issue
            ? [
                ...["issue", "edit", String(issue.number)],
                ...[...text, "--add-label", label],
              ]
            : ["issue", "create", ...text, "--label", label],
          task.body,
        );
      } catch (cause) {
        throw new Error(
          `Stopped at "${task.title}", with ${done} of ${matched.length} tasks done. Run it again to carry on.`,
          { cause },
        );
      }
    }
    done += 1;
    log(`${dryRun ? "Would " : ""}${verb}: ${name}`);
  }
}

if (import.meta.main) {
  const root = path.join(import.meta.dirname, "..");
  try {
    const { positionals, values } = parseArgs({
      allowPositionals: true,
      options: { "dry-run": { type: "boolean" } },
    });
    const [command, document, ...rest] = positionals;
    if (command !== "file" || !document || rest.length) {
      throw new Error(
        "Usage: node scripts/fleet.mjs file <document> [--dry-run]",
      );
    }
    file(readFileSync(document, "utf8"), {
      dryRun: values["dry-run"],
      gh: (args, input) =>
        execFileSync("gh", args, {
          cwd: root,
          input,
          encoding: "utf8",
          maxBuffer: 64 * 1024 * 1024,
          stdio: ["pipe", "pipe", "inherit"],
        }),
    });
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
