// Calls the real Anthropic API through the Claude Agent SDK: run with
// `pnpm test:live`, never `pnpm test`.
import { expect, it } from "vitest";

import { findModel } from "./models";
import { runReply } from "./reply";

it("answers a policy question through the researcher, the writer and the editor, in order", async () => {
  const result = await runReply(
    "Can a support agent approve a $250 refund alone?",
  );

  console.log(
    `${result.trace
      .map(
        ({ time, agent, event, tool, subagent }) =>
          `${time} ${agent} ${event} ${subagent ?? tool}`,
      )
      .join(
        "\n",
      )}\n\n${result.status}\n${result.text}\n\n$${result.dollars.toFixed(4)}`,
  );

  expect(["approved", "not_approved"]).toContain(result.status);
  expect(result.text).not.toBe("");

  const handoffs = result.trace
    .filter(({ event }) => event === "handoff")
    .map(({ subagent }) => subagent)
    // A run the guardrail blocked is run again: count the repeat once.
    .filter((subagent, i, all) => subagent !== all[i - 1]);
  expect(handoffs.slice(0, 3)).toEqual(["researcher", "writer", "editor"]);
  // Each subagent ran in the foreground, so each returned before the next began.
  const order = result.trace
    .filter(({ event }) => event === "handoff" || event === "return")
    .map(({ event }) => event);
  for (let i = 0; i < order.length; i += 2) {
    expect(order.slice(i, i + 2)).toEqual(["handoff", "return"]);
  }
  // The researcher read the policies through the knowledge server.
  expect(
    result.trace.some(
      ({ agent, tool }) =>
        agent === "researcher" && tool.startsWith("mcp__knowledge__"),
    ),
  ).toBe(true);
  expect(result.dollars).toBeLessThan(0.5);
  // Each model's tokens count in the chat's /cost only under a known id.
  for (const { model } of result.usage) expect(findModel(model)).toBeDefined();
});
