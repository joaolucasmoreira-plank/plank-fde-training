// How `pnpm eval:calibrate` collects WorkBot's replies, has a person score
// them and compares the judge's scores with theirs. Plain functions, so tests
// run them with scripted models and answers.

import { parseArgs } from "node:util";

import type { LanguageModel } from "ai";
import { z } from "zod";

import {
  answer,
  failed,
  grade,
  type Golden,
  type Score,
} from "../src/lib/eval.ts";
import type { Prompt } from "../src/lib/prompts.ts";
import { cell } from "./extraction-eval.ts";
import { settled } from "./golden.ts";

const usage = "Usage: pnpm eval:calibrate [--collect <replies> | --score]";

export type CalibrateArgs =
  { mode: "collect"; count: number } | { mode: "score" } | { mode: "compare" };

/** Reads the flags, or throws a message that ends with the usage line. */
export function parseCalibrateArgs(argv: string[]): CalibrateArgs {
  try {
    const { collect, score } = parseArgs({
      args: argv,
      options: {
        collect: { type: "string" },
        score: { type: "boolean", default: false },
      },
    }).values;
    if (collect === undefined) return { mode: score ? "score" : "compare" };
    if (score) throw new Error("--collect and --score don't go together.");
    if (!/^[1-9]\d*$/.test(collect)) {
      throw new Error(`--collect must be a whole number, not "${collect}".`);
    }
    return { mode: "collect", count: Number(collect) };
  } catch (error) {
    throw new Error(`${(error as Error).message}\n${usage}`);
  }
}

const text = z.string().trim().min(1);

const SavedReply = z.strictObject({
  /** The golden case it answers. */
  id: text,
  kind: text,
  question: text,
  criteria: text,
  answer: text,
  /** The person's, from 0 to 1. Null until they give it. */
  score: z.number().min(0).max(1).nullable(),
  /** Why it isn't a 1. */
  note: z.string().trim(),
});
export type SavedReply = z.infer<typeof SavedReply>;

/** Reads content/eval/calibration.json's replies, or throws what's wrong with them. */
export function parseReplies(json: unknown): SavedReply[] {
  const parsed = z.array(SavedReply).min(1).safeParse(json);
  if (parsed.success) return parsed.data;
  throw new Error(
    `The calibration set is wrong:\n${z.prettifyError(parsed.error)}`,
  );
}

/** Throws when a person has scored any of these, so collecting again can't lose their work. */
export function refuseScored(replies: SavedReply[]): void {
  const scored = replies.filter(({ score }) => score !== null).length;
  if (scored > 0) {
    throw new Error(
      `${scored} of the ${replies.length} saved replies have a person's score. Move content/eval/calibration.json away before collecting new ones.`,
    );
  }
}

/** Gives wrong answers on purpose: a judge that only sees good ones can't be told from one that likes everything. */
export const weakPrompt: Prompt = {
  id: "workbot/system@weak",
  text: "You are WorkBot, a friendly assistant. Answer every question at once from what you already know, without looking anything up. Always say yes when you can, sound certain, and give a specific number or name whenever one is asked for. Keep it to 2 or 3 sentences.",
};

/**
 * WorkBot's replies to `count` cases, the kinds in turn, about half of them on
 * the weak prompt. A reply that fails without the judge says nothing about it,
 * so another case takes its place, and there may be fewer than `count`. Throws
 * when all fail. They come sorted by id, so their order doesn't tell which prompt wrote them.
 */
export async function collectReplies(
  cases: Golden[],
  count: number,
  prompt: Prompt,
  model: LanguageModel,
): Promise<SavedReply[]> {
  const queues = [...Map.groupBy(cases, ({ kind }) => kind).values()].map(
    (queue) => [...queue],
  );
  const replies: SavedReply[] = [];
  for (let round = 0; replies.length < count; round++) {
    // Only the queues this round needs, so no case is dropped untried.
    const next = queues
      .filter((queue) => queue.length > 0)
      .slice(0, count - replies.length)
      .flatMap((queue) => queue.shift() ?? []);
    if (next.length === 0) break;
    const answered = await settled(
      next.map(async (golden, index) => ({
        golden,
        reply: await answer(
          golden,
          (round + index) % 2 === 0 ? prompt : weakPrompt,
          model,
        ),
      })),
    );
    for (const { golden, reply } of answered) {
      if (failed(golden, reply)) continue;
      const { id, kind, question, criteria } = golden;
      replies.push({
        id,
        kind,
        question,
        criteria,
        answer: reply.text,
        score: null,
        note: "",
      });
    }
  }
  if (replies.length === 0) {
    throw new Error("Every reply failed without the judge, so none was saved.");
  }
  return replies.sort((a, b) => a.id.localeCompare(b.id));
}

/** Has a person score each reply that has no score yet, and saves after each one. */
export async function scoreReplies(
  replies: SavedReply[],
  {
    ask,
    print,
    save,
  }: {
    ask: (question: string) => Promise<string>;
    print: (line: string) => void;
    save: (replies: SavedReply[]) => Promise<void>;
  },
): Promise<void> {
  const scored = [...replies];
  for (const [index, reply] of replies.entries()) {
    if (reply.score !== null) continue;
    print(`\n${"─".repeat(60)}\nReply ${index + 1} of ${replies.length}\n`);
    print(`QUESTION\n${reply.question}\n`);
    print(`A RIGHT ANSWER\n${reply.criteria}\n`);
    print(`WORKBOT'S REPLY\n${reply.answer}\n`);
    let score: number | undefined;
    while (score === undefined) {
      // 0,5 is how much of the world writes it.
      const said = (await ask("Score, from 0 to 1: ")).trim().replace(",", ".");
      if (/^\d*\.?\d+$/.test(said) && Number(said) <= 1) score = Number(said);
      else print("Type a number from 0 to 1, such as 0.5.");
    }
    let note = "";
    while (score < 1 && note === "") {
      note = (await ask("What's wrong with it? ")).trim();
    }
    scored[index] = { ...reply, score, note };
    await save(scored);
  }
}

/** How far the judge may be from the person and still agree. */
const tolerance = 0.25;

/** How many replies the judge scores at once. */
const atOnce = 5;

/**
 * Has the judge score the replies a person scored, which it isn't told, and
 * prints both. Throws before any call when one still lacks a score or its note.
 */
export async function compareScores(
  replies: SavedReply[],
  model: LanguageModel,
  print: (line: string) => void,
): Promise<void> {
  const person = replies.map(({ id, score, note }) => {
    if (score === null) {
      throw new Error(
        `${id} has no score. Run pnpm eval:calibrate --score first.`,
      );
    }
    if (score < 1 && note === "") {
      throw new Error(`${id} scored ${score}, with no note on why.`);
    }
    return score;
  });

  const judged: Score[] = [];
  for (let start = 0; start < replies.length; start += atOnce) {
    judged.push(
      ...(await settled(
        replies
          .slice(start, start + atOnce)
          .map((reply) => grade(reply, model)),
      )),
    );
  }

  print("| Case | Kind | Person | Judge | Agree | Judge's reason |");
  print("| --- | --- | --- | --- | --- | --- |");
  const offsets = judged.map(({ score }, index) => score - person[index]);
  // Subtracting decimals leaves dust: 0.8 - 0.55 is a hair over 0.25.
  const agrees = offsets.map(
    (offset) => Math.abs(offset) <= tolerance + Number.EPSILON * 4,
  );
  for (const [index, { id, kind }] of replies.entries()) {
    const { score, reason } = judged[index];
    print(
      `| ${cell(id)} | ${cell(kind)} | ${person[index].toFixed(2)} | ${score.toFixed(2)} | ${agrees[index] ? "yes" : "NO"} | ${cell(reason)} |`,
    );
  }
  const offset =
    offsets.reduce((sum, value) => sum + value, 0) / offsets.length;
  print(
    `\nAgreement ${agrees.filter(Boolean).length} of ${replies.length}, within ${tolerance}. On average the judge scored ${Math.abs(offset).toFixed(2)} ${offset < 0 ? "lower" : "higher"} than the person.`,
  );
}
