// Asks whether the research analyst's specialists earn their cost: the golden
// set's answer cases go to the analyst with its specialists, then to one agent
// on the large model and on the small, and the judge scores each report. The
// rule that picks a design is in cli/agent-comparison.ts.
//
//   ROUTES= pnpm compare:agents
//
// An empty ROUTES keeps the production routes. Searches match words only, as
// in pnpm eval. About a dollar a run; no case starts once $1 is spent.

import { readFile } from "node:fs/promises";

import { parseGolden, noiseOf } from "../src/lib/eval.ts";
import { investigate as withSpecialists } from "../src/lib/investigate.ts";
import { investigate as alone } from "../src/lib/investigate-one.ts";
import { canRun, defaultRoutes, modelFor, routes } from "../src/lib/routing.ts";
import { spend, unsavedTraces, withTrace } from "../src/lib/tracing.ts";
import { compareAgents, decide, type Design } from "./agent-comparison.ts";
import { printable } from "./commands.ts";

const tenant = "agents";
const maxDollars = 1;
const options = { braveSearchApiKey: null, embedder: undefined };

const oneAgent = (name: string, task: "research" | "read"): Design => ({
  name,
  investigate: async (question) => {
    const { text, report, usage } = await alone(
      question,
      modelFor(task),
      options,
    );
    return { text, report, dollars: usage.dollars };
  },
});

const designs: Design[] = [
  {
    name: "Analyst + specialists",
    investigate: async (question) => {
      const { text, report, total } = await withSpecialists(
        question,
        { analyst: modelFor("research"), specialist: modelFor("read") },
        options,
      );
      return { text, report, dollars: total.dollars };
    },
  },
  oneAgent("One agent, large", "research"),
  oneAgent("One agent, small", "read"),
];

let code = 0;
try {
  for (const task of ["research", "read", "judge"] as const) {
    if (routes[task][0] !== defaultRoutes[task][0]) {
      throw new Error(`ROUTES changes ${task}. Run with ROUTES= instead.`);
    }
  }
  if (!canRun("research", "read", "judge")) {
    throw new Error("Set ANTHROPIC_API_KEY in .env.local.");
  }
  const golden = parseGolden(
    JSON.parse(
      await readFile(
        new URL("../content/eval/golden.json", import.meta.url),
        "utf8",
      ),
    ),
  );
  const cases = golden.filter(({ kind }) => kind === "answer");
  const since = new Date();
  // A fallback's answer isn't the design's, and a call that wasn't counted
  // may be one, or hide what was spent.
  const check = async () => {
    const { dollars, fallbacks, unpriced } = await spend({ tenant }, since);
    if (fallbacks + unpriced + unsavedTraces() > 0) {
      throw new Error("A fallback answered, or a call wasn't counted.");
    }
    if (dollars >= maxDollars) {
      throw new Error(`Stopped: $${dollars.toFixed(2)} spent.`);
    }
  };
  const results = await withTrace({ tenant }, () =>
    compareAgents({
      cases,
      designs,
      judgeModel: modelFor("judge"),
      check,
      print: (line) => console.log(printable(line, { keepLines: true })),
    }),
  );
  const { dollars, fallbacks, unpriced } = await spend({ tenant }, since);
  if (fallbacks + unpriced + unsavedTraces() > 0) {
    throw new Error("A fallback answered, or a call wasn't counted.");
  }
  const { winner, cheaper } = decide(results, cases.length);
  const noise = noiseOf(Math.max(...results.map(({ sd }) => sd)), cases.length);
  console.log(
    `\nOver ${cases.length} questions; at most ${noise.toFixed(2)} is noise. The run cost $${dollars.toFixed(2)}, the judge included.`,
  );
  console.log(`The rule picks: ${winner.name}.`);
  if (cheaper.length > 0) {
    console.log(
      `It costs more than ${cheaper.map(({ name }) => name).join(" and ")}: a person decides.`,
    );
  }
} catch (error) {
  console.error(
    printable(error instanceof Error ? error.message : String(error)),
  );
  code = 1;
}
// The database connection stays open, which would keep Node running.
process.stdout.write("", () => process.exit(code));
