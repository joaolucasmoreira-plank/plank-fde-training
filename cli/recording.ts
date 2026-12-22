// How `pnpm video` reads its arguments and prints a recording. Plain
// functions, so tests call them without ffmpeg or a model.

import { findModel, requestCost } from "../src/lib/models.ts";
import {
  clock,
  defaultEvery,
  type Span,
  type Usage,
} from "../src/lib/video.ts";

/** The most seconds `--every` may ask between frames. */
const maxEvery = 60;

const videoUsage = `Usage: pnpm video <file> [--every n] [--ask "<question>"]  (n seconds from 1 to ${maxEvery}, ${defaultEvery} by default)`;

export type VideoArgs = { file: string; every: number; ask?: string };

/** Reads `<file> [--every n] [--ask "<question>"]`, or throws a message that ends with the usage line. */
export function parseVideoArgs(argv: string[]): VideoArgs {
  const fail = (message: string): never => {
    throw new Error(`${message}\n${videoUsage}`);
  };
  let file: string | undefined;
  let every = defaultEvery;
  let ask: string | undefined;
  const value = (i: number, name: string): [string, number] => {
    const arg = argv[i];
    if (arg.startsWith(`${name}=`)) return [arg.slice(name.length + 1), i];
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) {
      fail(`${name} takes a value.`);
    }
    return [next as string, i + 1];
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--every" || arg.startsWith("--every=")) {
      let raw: string;
      [raw, i] = value(i, "--every");
      if (!/^\d+$/.test(raw)) fail("--every takes a whole number of seconds.");
      every = Number(raw);
      if (every < 1 || every > maxEvery) {
        fail(`--every must be from 1 to ${maxEvery}.`);
      }
    } else if (arg === "--ask" || arg.startsWith("--ask=")) {
      [ask, i] = value(i, "--ask");
      if (ask.trim() === "") fail("--ask takes a question.");
    } else if (arg.startsWith("-")) {
      fail(`Unknown option ${arg}.`);
    } else if (file === undefined) {
      file = arg;
    } else {
      fail("Give one recording.");
    }
  }
  if (file === undefined) fail("Give the recording to read.");
  return { file: file as string, every, ask };
}

/**
 * The first line: how many frames, from how long a recording when its
 * container says, and where the frame limit stopped short of its end.
 */
export function formatFrameCount(
  frames: number,
  seconds: number | null,
  every: number,
): string {
  const count = `${frames} ${frames === 1 ? "frame" : "frames"}`;
  const from =
    seconds === null ? "" : ` from a ${Math.round(seconds)}-second recording`;
  const short =
    seconds !== null && frames * every < seconds
      ? ` They stop at ${clock(frames * every)}: the rest isn't read.`
      : "";
  return `${count}${from}, one every ${every} s.${short}`;
}

/** One line per span: `0:00–0:04 Login page`, or one time for a single frame. */
export function formatTimeline(timeline: Span[]): string {
  return timeline
    .map((span) =>
      span.from === span.to
        ? `${clock(span.from)} ${span.text}`
        : `${clock(span.from)}–${clock(span.to)} ${span.text}`,
    )
    .join("\n");
}

/** The run's tokens and dollars, each call priced on its own at its model's price. */
export function formatCost(calls: (Usage & { model: string })[]): string {
  const names = [...new Set(calls.map(({ model }) => model))];
  const known = names.every((name) => findModel(name) !== undefined);
  let inputTokens = 0;
  let outputTokens = 0;
  let cost = 0;
  for (const call of calls) {
    inputTokens += call.inputTokens;
    outputTokens += call.outputTokens;
    const model = findModel(call.model);
    if (model !== undefined) cost += requestCost(model, call);
  }
  return `${inputTokens.toLocaleString("en-US")} tokens in and ${outputTokens.toLocaleString("en-US")} out, ${!known ? "cost unknown" : `$${cost.toFixed(4)}`} on ${names.join(" and ")}.`;
}
