// Calls the real Anthropic API: run with `pnpm test:live`, never `pnpm test`.
import { MemorySaver } from "@langchain/langgraph";
import { expect, it } from "vitest";

import {
  maxModelCalls,
  questionOn,
  researchModel,
  type ResearchResult,
} from "./research-agent";
import { researchOnClaude } from "./research-claude";
import { researchOnLangGraph } from "./research-langgraph";
import { researchOnOpenAI } from "./research-openai";
import { aiModel } from "./routing";

const topic = "parent";
const question = questionOn(topic);

const runs: [string, () => Promise<ResearchResult>][] = [
  [
    "LangGraph.js",
    () =>
      researchOnLangGraph({
        topic,
        thread: "live",
        model: aiModel("anthropic", researchModel),
        saver: new MemorySaver(),
      }),
  ],
  ["the Claude Agent SDK", () => researchOnClaude(question)],
  [
    "the OpenAI Agents SDK",
    () => researchOnOpenAI(question, aiModel("anthropic", researchModel)),
  ],
];

it.each(runs)(
  "researches parental leave on %s, with a report from the right document",
  async (name, run) => {
    const { report, findings, usage, dollars } = await run();
    console.log(
      `${name}: ${usage.modelCalls} calls, $${dollars.toFixed(4)}\n${report}`,
    );
    expect(report).toContain("16 weeks");
    expect(findings.map(({ source }) => source)).toContain("Parental leave");
    expect(usage.modelCalls).toBeLessThanOrEqual(maxModelCalls);
    expect(dollars).toBeGreaterThan(0);
  },
);
