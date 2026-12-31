// Checks the judge, the model that scores the chat's answers in pnpm eval,
// against a person:
//
//   pnpm eval:calibrate --collect 20   saves WorkBot's replies to 20 cases
//   pnpm eval:calibrate --score        a person scores them, one at a time
//   pnpm eval:calibrate                the judge scores them too, and both show
//
// The replies and the person's scores live in content/eval/calibration.json.
// Like pnpm eval, it loads .env.local with Node's --env-file-if-exists and
// runs with the react-server condition.

import { readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline/promises";

import { parseGolden } from "../src/lib/eval.ts";
import { settings } from "../src/lib/customer.ts";
import { canRun, modelFor, modelOf } from "../src/lib/routing.ts";
import { systemPrompt, systemVersion } from "../src/lib/system-prompt.ts";
import { withTrace } from "../src/lib/tracing.ts";
import {
  collectReplies,
  compareScores,
  parseCalibrateArgs,
  parseReplies,
  refuseScored,
  scoreReplies,
  type SavedReply,
} from "./calibration.ts";
import { printable } from "./commands.ts";

const evals = path.join(import.meta.dirname, "../content/eval");
const file = path.join(evals, "calibration.json");
const read = async (name: string) =>
  JSON.parse(await readFile(path.join(evals, name), "utf8"));
/** Swaps the whole file in at once, so stopping midway can't cut the scores short. */
async function save(replies: SavedReply[]): Promise<void> {
  await writeFile(`${file}.tmp`, `${JSON.stringify(replies, null, 2)}\n`);
  await rename(`${file}.tmp`, file);
}

/** The saved replies, or null before the first collection. */
async function saved(): Promise<SavedReply[] | null> {
  try {
    return parseReplies(await read("calibration.json"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

const print = (line: string) =>
  console.log(printable(line, { keepLines: true }));

let code = 0;
try {
  const args = parseCalibrateArgs(process.argv.slice(2));
  const replies = await saved();
  if (args.mode === "collect") {
    if (replies) refuseScored(replies);
    const cases = parseGolden(await read("golden.json"));
    if (args.count > cases.length) {
      throw new Error(`There are only ${cases.length} cases to answer.`);
    }
    if (!canRun("chat"))
      throw new Error("Set ANTHROPIC_API_KEY in .env.local.");
    const collected = await withTrace({ person: "eval" }, () =>
      collectReplies(
        cases,
        args.count,
        { id: systemVersion, text: systemPrompt },
        modelFor("chat"),
      ),
    );
    await save(collected);
    print(
      `Saved ${collected.length} replies to ${path.relative(process.cwd(), file)}. Score them with pnpm eval:calibrate --score.`,
    );
    if (collected.length < args.count) {
      throw new Error(
        `Only ${collected.length} of ${args.count}: the other cases failed without the judge.`,
      );
    }
  } else if (!replies) {
    throw new Error(
      "There are no replies yet. Run pnpm eval:calibrate --collect 20 first.",
    );
  } else if (args.mode === "score") {
    if (!process.stdin.isTTY) {
      throw new Error(
        "A person gives the scores, so --score needs a terminal.",
      );
    }
    const terminal = createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    // Ctrl+C or Ctrl+D: every score given is saved already.
    terminal.once("close", () => process.exit(0));
    await scoreReplies(replies, {
      ask: (question) => terminal.question(question),
      print,
      save,
    });
    print("\nEvery reply has a score. Compare with pnpm eval:calibrate.");
  } else {
    if (!canRun("judge"))
      throw new Error("Set ANTHROPIC_API_KEY in .env.local.");
    // With no fallback: another model's scores would pass for this one's.
    const model = modelOf(settings.routes.judge[0]);
    print(`${replies.length} replies, judged by ${model.modelId}\n`);
    await withTrace({ person: "eval" }, () =>
      compareScores(replies, model, print),
    );
  }
} catch (error) {
  console.error(
    printable(error instanceof Error ? error.message : String(error), {
      keepLines: true,
    }),
  );
  code = 1;
}
// The database connection stays open, which would keep Node running. A pipe
// on macOS takes writes asynchronously, so exit once they're out.
process.stdout.write("", () => process.exit(code));
