// Calls the real Anthropic API, so it costs a fraction of a cent: run with
// `pnpm test:live`, never `pnpm test`.
import {
  parseJsonEventStream,
  readUIMessageStream,
  uiMessageChunkSchema,
  type UIMessage,
  type UIMessageChunk,
} from "ai";
import { expect, it, vi } from "vitest";

import { chatTools, streamReply } from "./chat";
import { query } from "./db";
import { asOwner } from "./test-database";
import { systemPrompt, systemVersion } from "./system-prompt";
import { modelOf } from "./routing";
import { readingTools } from "./tools";

// Hard enough that the small model thinks before it answers.
const puzzle = user(
  "m1",
  "Three people split 17 laptops so that each gets an odd number and no two get the same. Work out how many ways there are, carefully.",
);

function user(id: string, text: string): UIMessage {
  return { id, role: "user", parts: [{ type: "text", text }] };
}

/** Each state of the reply as the chat page holds it, the whole reply last. */
async function reply(messages: UIMessage[], note: string) {
  const errors: unknown[] = [];
  const response = await streamReply({
    messages,
    tools: chatTools(readingTools(), "agent"),
    model: modelOf("anthropic/small"),
    system: { id: systemVersion, text: systemPrompt },
    note,
    log: (_message, error) => errors.push(error),
  });
  const stream = parseJsonEventStream({
    stream: response.body!,
    schema: uiMessageChunkSchema,
  }).pipeThrough(
    new TransformStream({
      transform(chunk, controller) {
        if (!chunk.success) throw chunk.error;
        controller.enqueue(chunk.value as UIMessageChunk);
      },
    }),
  );
  const states: UIMessage[] = [];
  for await (const state of readUIMessageStream({
    stream,
    onError: (error) => errors.push(error),
  })) {
    states.push({ ...structuredClone(state), id: "m2" });
  }
  expect(errors).toEqual([]);
  return states;
}

const has = (message: UIMessage, type: string) =>
  message.parts.some((part) => part.type === type);

it("answers after the note changes, whether the earlier reply ended or was stopped while thinking", async () => {
  const states = await reply([puzzle], "The person is called Ana.");
  const whole = states.at(-1)!;
  const stopped = states.findLast(
    (state) =>
      !has(state, "text") &&
      state.parts.some(
        (part) => part.type === "reasoning" && part.state === "streaming",
      ),
  )!;
  expect(has(whole, "reasoning")).toBe(true);
  expect(has(whole, "text")).toBe(true);
  expect(stopped).toBeDefined();

  const note = "The person is called Ana and works in support.";
  for (const earlier of [whole, stopped]) {
    const next = await reply(
      [puzzle, earlier, user("m3", "Say that in one line.")],
      note,
    );
    expect(has(next.at(-1)!, "text")).toBe(true);
  }
});

it("reads the tools and the prompt from the cache on a conversation's next call", async () => {
  await asOwner("truncate traces");
  const hello = user("m1", "Hello");
  const first = (await reply([hello], "The person is called Ana.")).at(-1)!;
  await reply([hello, first, user("m3", "Thanks")], "They work in support.");

  await vi.waitFor(async () => {
    const calls = await query<{ cached: number }>(
      "select cached from traces order by seq",
    );
    expect(calls.length).toBeGreaterThanOrEqual(2);
    expect(calls.at(-1)!.cached).toBeGreaterThan(0);
  });
});
