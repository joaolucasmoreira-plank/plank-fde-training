// Calls the real Anthropic API through /api/chat, with the small model:
// run with `pnpm test:live`, never `pnpm test`.
import { expect, it, vi } from "vitest";

import { config } from "@/lib/config";
import { listMemories } from "@/lib/memory";

import { POST } from "./route";
import { PostChatResponse } from "./types";

// The small model, whatever CHAT_MODEL says in .env.local.
vi.mock("@/lib/config", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/config")>();
  return {
    ...actual,
    config: { ...actual.config, chatModel: "claude-haiku-5-5" },
  };
});

// Signed in: the live test checks the model, not the sign-in.
vi.mock("@/lib/auth", () => ({
  currentUser: async () => ({
    email: "live@example.com",
    name: "Live",
    admin: false,
  }),
}));

// after() runs what it's given once the test says the response is out.
const scheduled = vi.hoisted(() => [] as (() => Promise<void>)[]);
vi.mock("next/server", () => ({
  after: (task: Promise<void> | (() => Promise<void>)) => {
    // A promise, such as a trace being saved, already runs.
    if (typeof task === "function") scheduled.push(task);
  },
}));

function ask(text: string) {
  return POST(
    new Request("http://localhost/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: "live-chat",
        messages: [{ id: "m1", role: "user", parts: [{ type: "text", text }] }],
      }),
    }),
  );
}

it("remembers at least one fact about the person after a real reply", async () => {
  const response = await ask(
    "I'm on the Support team and I like short answers. What's the capital of France?",
  );
  expect(response.status).toBe(200);
  await response.text();
  for (const task of scheduled.splice(0)) await task();

  const memories = await listMemories("live@example.com");
  console.log("Remembered:", memories);
  expect(memories.length).toBeGreaterThanOrEqual(1);
});

it("streams a calculator call from the real small model, then its answer", async () => {
  const response = await ask("What is 1234 * 5678?");

  expect(response.status).toBe(200);
  const parts = (await response.text())
    .split("\n")
    .filter((line) => line.startsWith("data: ") && line !== "data: [DONE]")
    .map((line) => PostChatResponse.parse(JSON.parse(line.slice(6))));
  const answer = parts
    .filter(({ type }) => type === "text-delta")
    .map(({ delta }) => delta)
    .join("");
  console.log(
    `${config.chatModel} streamed ${parts.length} parts and answered: ${answer}`,
  );

  expect(parts).not.toContainEqual(expect.objectContaining({ type: "error" }));
  const call = parts.find(
    (part) =>
      part.type === "tool-input-available" && part.toolName === "calculator",
  );
  expect(call).toBeDefined();
  expect(parts).toContainEqual(
    expect.objectContaining({
      type: "tool-output-available",
      toolCallId: call!.toolCallId,
      output: "7006652",
    }),
  );
  expect(answer.replace(/[,\s]/g, "")).toContain("7006652");
  expect(parts.at(-1)?.type).toBe("finish");
});
