// Reads a recording's picture: how many frames it gave, a timeline of what
// it shows, and with --ask an answer that says when, then the run's tokens
// and dollars. The sound is never read.
//
//   pnpm video <file> [--every n] [--ask "<question>"]
//
// Like pnpm scrape, it loads .env.local with Node's --env-file-if-exists and
// runs with the react-server condition, so src/lib/config.ts's `server-only`
// import loads its empty build. It runs the ffmpeg that ships with the app
// (ffmpeg-static), and looks at frames on the read task's model.

import { modelFor } from "../src/lib/routing.ts";
import { withTrace } from "../src/lib/tracing.ts";
import { printable } from "./commands.ts";
import {
  askRecording,
  defaultBatch,
  describeFrames,
  duration,
  extractFrames,
  summarize,
  type Usage,
} from "../src/lib/video.ts";
import {
  formatCost,
  formatFrameCount,
  formatTimeline,
  parseVideoArgs,
} from "./recording.ts";

const message = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

let args;
try {
  args = parseVideoArgs(process.argv.slice(2));
} catch (error) {
  console.error(message(error));
  process.exit(1);
}

// Each model call joins as it answers, so a run that fails still says what
// it spent.
const spent: Usage[] = [];
const model = modelFor("read");
const cost = () =>
  formatCost(spent.map((call) => ({ ...call, model: model.modelId })));
const terminal = { tenant: "terminal" };
try {
  const [frames, seconds] = await Promise.all([
    extractFrames(args.file, { every: args.every }),
    duration(args.file),
  ]);
  console.log(formatFrameCount(frames.length, seconds, args.every));
  const batches = Math.ceil(frames.length / defaultBatch);
  console.error(
    `Describing them in ${batches} ${batches === 1 ? "call" : "calls"}…`,
  );
  const scenes = await withTrace(terminal, () =>
    describeFrames(frames, model, spent),
  );
  const timeline = await withTrace(terminal, () =>
    summarize(scenes, model, spent),
  );
  // The model's words can quote a frame, so control characters print as
  // escapes, never reaching the terminal.
  console.log(
    `\nTimeline:\n${printable(formatTimeline(timeline), { keepLines: true })}`,
  );
  const question = args.ask;
  if (question !== undefined) {
    const answer = await withTrace(terminal, () =>
      askRecording(scenes, question, model, spent, args.every),
    );
    console.log(
      `\nQ: ${printable(question)}\nA: ${printable(answer, { keepLines: true })}`,
    );
  }
  console.log(`\n${cost()}`);
} catch (error) {
  console.error(
    printable(`Couldn't read ${args.file}: ${message(error)}`, {
      keepLines: true,
    }),
  );
  if (spent.length > 0) console.error(cost());
  process.exit(1);
}
// The traces leave a database connection open, which would keep Node
// running. A pipe on macOS takes writes asynchronously, so exit once they're out.
process.stdout.write("", () => process.exit(0));
