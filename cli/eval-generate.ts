// Drafts cases for the evals into content/eval/candidates, a folder git
// ignores. Nothing here is a case yet: review each one, then copy it to
// content/eval by hand. cli/AGENTS.md says how.
//
//   pnpm eval:generate --task chat|triage|extract --count 12
//
// The generate task's model writes them: it isn't the one the evals test.
// For triage it also copies the most recent requests from DATABASE_URL's
// Postgres, which no model sees. Like pnpm eval, it loads .env.local with
// Node's --env-file-if-exists and runs with the react-server condition.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { parseIntake } from "../src/lib/eval.ts";
import { canRun, modelFor } from "../src/lib/routing.ts";
import { withTrace } from "../src/lib/tracing.ts";
import {
  chatCandidates,
  documentCandidates,
  parseGenerateArgs,
  requestCandidates,
  triageCandidates,
} from "./candidates.ts";
import { printable } from "./commands.ts";

const evals = path.join(import.meta.dirname, "../content/eval");
const read = async (name: string) =>
  JSON.parse(await readFile(path.join(evals, name), "utf8"));

let code = 0;
try {
  const { task, count } = parseGenerateArgs(process.argv.slice(2));
  if (!canRun("generate")) {
    throw new Error("Set ANTHROPIC_API_KEY in .env.local.");
  }
  const model = modelFor("generate");
  // A folder a run, so no run replaces another's candidates.
  const stamp = new Date().toISOString().replaceAll(":", "-");
  const folder = path.join(evals, "candidates", `${task}-${stamp}`);
  const save = async (name: string, text: string) => {
    await mkdir(folder, { recursive: true });
    await writeFile(path.join(folder, name), text);
  };
  const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

  const { written, failures } = await withTrace(
    { tenant: "eval" },
    async () => {
      if (task === "chat") {
        const { drafts, failures } = await chatCandidates(count, model);
        await save("golden.json", json(drafts));
        return { written: `${drafts.length} cases`, failures };
      }
      if (task === "triage") {
        const known = parseIntake(await read("intake.json"));
        const requests = await requestCandidates(count);
        const { drafts, failures } = await triageCandidates(
          count,
          model,
          known,
        );
        await save("intake.json", json([...requests, ...drafts]));
        return {
          written: `${drafts.length} messages and ${requests.length} real requests`,
          failures,
        };
      }
      const known = Object.keys(await read("documents/expected.json"));
      const { drafts, failures } = await documentCandidates(
        count,
        model,
        known,
      );
      for (const { name, html } of drafts) await save(`${name}.html`, html);
      await save(
        "expected.json",
        json(
          Object.fromEntries(drafts.map(({ name, label }) => [name, label])),
        ),
      );
      return { written: `${drafts.length} documents`, failures };
    },
  );
  console.log(
    `Wrote ${written} to ${path.relative(process.cwd(), folder)}. Review each one before it joins the evals.`,
  );
  if (failures.length > 0) {
    throw new Error(`Some drafts failed:\n${failures.join("\n")}`);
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
