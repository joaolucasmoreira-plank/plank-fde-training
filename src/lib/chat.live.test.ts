// Calls the real Anthropic API, so it costs a fraction of a cent: run with
// `pnpm test:live`, never `pnpm test`.
import {
  parseJsonEventStream,
  readUIMessageStream,
  uiMessageChunkSchema,
  type UIMessage,
  type UIMessageChunk,
} from "ai";
import { expect, it } from "vitest";

import { chatModel, chatTools, streamReply } from "./chat";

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
    tools: chatTools(),
    model: chatModel("small"),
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
