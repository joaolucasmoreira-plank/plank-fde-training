// Does a task in a web page the way a person would, from screenshots: each
// step's action and its reason print as it happens, then the result on
// stdout, and how the run ended with its tokens and dollars on stderr.
//
//   pnpm browse --start <url> [--steps n] "<task>"
//
// Like pnpm scrape, it loads .env.local with Node's --env-file-if-exists and
// runs with the react-server condition, so src/lib/config.ts's `server-only`
// import loads its empty build. It drives the installed Google Chrome, kept
// to the start site and public addresses, on claude-haiku-5-5 with
// ANTHROPIC_API_KEY. A file: start is served alone from 127.0.0.1, since the
// browser starts only at http or https.

import {
  browse,
  serveLocalFile,
  untilAborted,
  type LocalFile,
} from "../src/lib/browse.ts";
import { chromeBrowser, type Browser } from "../src/lib/browser-agent.ts";
import { agentModel } from "../src/lib/investigate.ts";
import { withTrace } from "../src/lib/tracing.ts";
import {
  browseModel,
  formatBrowseReport,
  parseBrowseArgs,
  resultLine,
  stepLine,
  stoppedLine,
} from "./browsing.ts";

const message = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

let args;
try {
  args = parseBrowseArgs(process.argv.slice(2));
} catch (error) {
  console.error(message(error));
  process.exit(1);
}

/** The longest a whole run may take. */
const runTimeoutMs = 5 * 60_000;

// Ctrl-C ends the run between steps, so the browser and the server still close.
const interrupted = new AbortController();
process.once("SIGINT", () => interrupted.abort(new Error("interrupted")));

// The deadline starts before Chrome does, so it covers the whole run.
const signal = AbortSignal.any([
  interrupted.signal,
  AbortSignal.timeout(runTimeoutMs),
]);

let local: LocalFile | undefined;
let launching: Promise<Browser> | undefined;
let browser: Browser | undefined;
let code = 1;
try {
  if (args.file !== undefined) local = await serveLocalFile(args.file);
  const start = local?.url ?? args.start;
  launching = chromeBrowser(start);
  const opened = await untilAborted(launching, signal);
  browser = opened;
  const result = await withTrace({ tenant: "terminal" }, () =>
    browse(args.task, start, agentModel(browseModel), opened, {
      maxSteps: args.steps,
      signal,
      on: { step: (step) => console.error(stepLine(step)) },
    }),
  );
  console.error(formatBrowseReport(result));
  console.log(`\n${resultLine(result.result)}`);
  code = result.outcome === "done" ? 0 : 1;
} catch (error) {
  console.error(stoppedLine(error));
} finally {
  // A Chrome still starting when the run ended closes once it's up.
  const closing = browser ?? (await launching?.catch(() => undefined));
  await closing?.close().catch(() => {});
  await local?.close();
}
// Exit once stdout has taken the result, as a pipe on macOS writes later.
process.stdout.write("", () => process.exit(code));
