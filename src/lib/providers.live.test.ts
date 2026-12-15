// Calls the real Anthropic API, and Ollama when it runs on this machine: run
// with `pnpm test:live`, never `pnpm test`.
import { describe, expect, it } from "vitest";

import {
  anthropic,
  anthropicModels,
  qwen,
  type Provider,
  type Usage,
} from "./providers";
import type { ToolCall } from "./tool";
import { calculator } from "./tools";

const haiku = anthropicModels.find((model) => model.id === "claude-haiku-5-5")!;

function haikuCost(usage: Usage[]): number {
  return usage.reduce(
    (dollars, { inputTokens, outputTokens }) =>
      dollars +
      (inputTokens * haiku.price.input + outputTokens * haiku.price.output) /
        1_000_000,
    0,
  );
}

function tokens(usage: Usage[]): string {
  const input = usage.reduce((sum, { inputTokens }) => sum + inputTokens, 0);
  const output = usage.reduce((sum, { outputTokens }) => sum + outputTokens, 0);
  return `${input} input tokens, ${output} output tokens`;
}

it("gets a one-word answer from Claude Haiku for under a cent", async () => {
  let reply = "";
  const { usage } = await anthropic().stream(
    {
      model: haiku.id,
      system: "Answer in one word.",
      maxTokens: 64,
      messages: [
        { role: "user", content: "What color is a clear daytime sky?" },
      ],
    },
    { text: (text) => (reply += text) },
  );

  const cost = haikuCost(usage);
  console.log(
    `${haiku.id} replied "${reply}": ${tokens(usage)}, $${cost.toFixed(6)}`,
  );

  expect(reply).toMatch(/blue/i);
  expect(usage).toHaveLength(1);
  expect(usage[0].inputTokens).toBeGreaterThan(0);
  expect(usage[0].outputTokens).toBeGreaterThan(0);
  expect(cost).toBeLessThan(0.01);
});

it("takes an effort on Claude Haiku", async () => {
  let reply = "";
  const { stop } = await anthropic().stream(
    {
      model: haiku.id,
      effort: "low",
      system: "Answer in one word.",
      maxTokens: 64,
      messages: [{ role: "user", content: "Say hi." }],
    },
    { text: (text) => (reply += text) },
  );

  console.log(`${haiku.id} at low effort replied "${reply}"`);
  expect(stop).toBe("done");
  expect(reply).not.toBe("");
});

// Ollama runs only on a machine that set it up, so its test skips elsewhere.
const ollamaRunning = await fetch("http://localhost:11434/api/tags").then(
  (response) => response.ok,
  () => false,
);
if (!ollamaRunning) {
  console.log("Skipping Qwen: Ollama isn't running at http://localhost:11434.");
}

describe.each([
  { name: "Claude Haiku", provider: () => anthropic(), skip: false },
  { name: "Qwen", provider: () => qwen(), skip: !ollamaRunning },
] satisfies { name: string; provider: () => Provider; skip: boolean }[])(
  "$name",
  ({ name, provider, skip }) => {
    it.skipIf(skip)(
      "multiplies 1234 by 5678 through the calculator",
      async () => {
        let reply = "";
        const calls: ToolCall[] = [];

        const { usage, stop } = await provider().stream(
          {
            maxTokens: 512,
            tools: [calculator],
            messages: [{ role: "user", content: "What is 1234 * 5678?" }],
          },
          {
            text: (text) => (reply += text),
            tool: (call) => {
              console.log(
                `${name} called ${call.name} ${JSON.stringify(call.input)}: ${call.result}`,
              );
              calls.push(call);
            },
          },
        );

        console.log(
          `${name} replied "${reply}" in ${usage.length} requests: ${tokens(usage)}`,
        );
        expect(stop).toBe("done");
        expect(calls.some((call) => call.name === "calculator")).toBe(true);
        expect(calls.every((call) => !call.failed)).toBe(true);
        expect(reply).toMatch(/7,?006,?652/);
      },
    );
  },
);
