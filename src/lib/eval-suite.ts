// The cases of the 3 evals, in one shape. `pnpm eval` runs them on the models
// WorkBot uses and `pnpm routes` on every model in the routing table, so both
// score the same answers the same way. cli/ runs this file in Node, so it
// imports packages and relative paths only, and the app never loads it.

import { readFile } from "node:fs/promises";
import path from "node:path";

import {
  NoObjectGeneratedError,
  NoOutputGeneratedError,
  type LanguageModel,
} from "ai";

import { loadDocuments, scoreDocument, type Label } from "./eval-documents.ts";
import {
  answer,
  judge,
  parseGolden,
  parseIntake,
  triageScore,
  type Golden,
  type IntakeCase,
  type Score,
} from "./eval.ts";
import type { Source } from "./extract.ts";
import { triage } from "./intake.ts";
import type { Prompt } from "./prompts.ts";

export const evalTasks = ["chat", "extract", "triage"] as const;
export type EvalTask = (typeof evalTasks)[number];

export type Case = {
  id: string;
  /** What the case is about, for its row: a kind, or a team and priority. */
  kind: string;
  smoke: boolean;
  /**
   * Scores a case on the models that do each task. Only the tested models'
   * own calls go through `ask`, so a caller can tell them from the judge's.
   */
  score: (
    modelFor: (task: EvalTask) => LanguageModel,
    ask?: <T>(call: () => Promise<T>) => Promise<T>,
  ) => Promise<Score>;
};

const read = async (name: string) =>
  JSON.parse(
    await readFile(
      path.join(import.meta.dirname, "../../content/eval", name),
      "utf8",
    ),
  );

export const chatCase = (
  golden: Golden,
  prompt: Prompt,
  judgeModel: LanguageModel,
): Case => ({
  id: golden.id,
  kind: golden.kind,
  smoke: golden.smoke ?? false,
  score: async (modelFor, ask = (call) => call()) => {
    const reply = await ask(() => answer(golden, prompt, modelFor("chat")));
    return judge(golden, reply, judgeModel);
  },
});

/** The share of a document's checked fields that are right, or 0 when its kind is wrong: WorkBot would read it with the wrong schema. */
export const documentCase = (
  id: string,
  label: Exclude<Label, { kind: "none" }>,
  source: Source,
): Case => ({
  id,
  kind: label.kind,
  smoke: label.smoke ?? false,
  score: async (modelFor, ask = (call) => call()) => {
    const { told, right, scored, wrong } = await ask(() =>
      scoreDocument(id, label, source, {
        triage: modelFor("triage"),
        extract: modelFor("extract"),
      }),
    );
    if (told !== label.kind) {
      return {
        score: 0,
        reason: `Told as ${told ?? "nothing"}.${wrong && ` Wrong: ${wrong}`}`,
      };
    }
    return {
      score: right / scored,
      reason: wrong ? `Wrong: ${wrong}` : "Every field is right.",
    };
  },
});

/** Half for the team, half for the priority, and 0 for an answer that isn't a triage. */
export const triageCase = (expected: IntakeCase): Case => ({
  id: expected.id,
  kind: `${expected.team}, ${expected.priority}`,
  smoke: expected.smoke ?? false,
  score: async (modelFor, ask = (call) => call()) => {
    try {
      const said = await ask(() =>
        triage(expected.message, modelFor("triage")),
      );
      return {
        score: triageScore(expected, said),
        reason: `Said ${said.team}, ${said.priority}.`,
      };
    } catch (error) {
      if (
        NoObjectGeneratedError.isInstance(error) ||
        NoOutputGeneratedError.isInstance(error)
      ) {
        return { score: 0, reason: "The answer isn't a triage." };
      }
      throw error;
    }
  },
});

export const chatSuite = async (
  prompt: Prompt,
  judgeModel: LanguageModel,
): Promise<Case[]> =>
  parseGolden(await read("golden.json")).map((golden) =>
    chatCase(golden, prompt, judgeModel),
  );

/** Needs the installed Google Chrome, which renders the documents. */
export async function extractSuite(): Promise<Case[]> {
  const { labels, sources } = await loadDocuments();
  return Object.entries(labels).flatMap(([name, label]) =>
    // One labeled none has no fields to score.
    label.kind === "none" ? [] : [documentCase(name, label, sources[name])],
  );
}

export const triageSuite = async (): Promise<Case[]> =>
  parseIntake(await read("intake.json")).map(triageCase);
