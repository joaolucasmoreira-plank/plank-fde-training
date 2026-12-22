import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

import { query } from "./db.ts";
import { indexKnowledge } from "./knowledge.ts";
import {
  dollarsOf,
  maxModelCalls,
  researchModel,
  researchPrompt,
} from "./research-agent.ts";
import { researchOnClaude } from "./research-claude.ts";
import { withTrace } from "./tracing.ts";

// The Claude Agent SDK runs Claude Code as a separate process, which no mock
// reaches. So it runs for real here, against a local server that answers as
// the Anthropic API would, from a script.

type Block =
  | { type: "text"; text: string }
  | { type: "tool_use"; id: string; name: string; input: unknown };
type Request = {
  system: unknown;
  tools?: { name: string }[];
  messages: { role: string; content: unknown }[];
};

let ids = 0;
const call = (name: string, input: unknown): Block => ({
  type: "tool_use",
  id: `toolu_${++ids}`,
  name,
  input,
});
const shared = (name: string, input: unknown) =>
  call(`mcp__research__${name}`, input);

let server: Server;
let requests: Request[] = [];
/** What each request gets, the last one repeating. "cut" drops the connection midway. */
let script: (Block[] | "cut")[] = [];

/** Streams one answer, with 100 tokens in, 400 from the cache and 50 out. */
function answer(blocks: Block[]): string {
  const events: Record<string, unknown>[] = [
    {
      type: "message_start",
      message: {
        id: `msg_${++ids}`,
        type: "message",
        role: "assistant",
        model: researchModel,
        content: [],
        stop_reason: null,
        usage: {
          input_tokens: 100,
          cache_read_input_tokens: 400,
          output_tokens: 1,
        },
      },
    },
  ];
  blocks.forEach((block, index) => {
    const start =
      block.type === "text" ? { ...block, text: "" } : { ...block, input: {} };
    const delta =
      block.type === "text"
        ? { type: "text_delta", text: block.text }
        : {
            type: "input_json_delta",
            partial_json: JSON.stringify(block.input),
          };
    events.push(
      { type: "content_block_start", index, content_block: start },
      { type: "content_block_delta", index, delta },
      { type: "content_block_stop", index },
    );
  });
  const used = blocks.some(({ type }) => type === "tool_use");
  events.push(
    {
      type: "message_delta",
      delta: { stop_reason: used ? "tool_use" : "end_turn" },
      usage: { output_tokens: 50 },
    },
    { type: "message_stop" },
  );
  return events
    .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
    .join("");
}

beforeAll(async () => {
  // Building the index takes a while when every test file runs at once.
  await indexKnowledge();
  server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      if (!request.url?.startsWith("/v1/messages?")) {
        response.writeHead(404).end("{}");
        return;
      }
      const next = script[Math.min(requests.length, script.length - 1)];
      requests.push(JSON.parse(body) as Request);
      response.writeHead(200, { "content-type": "text/event-stream" });
      if (next === "cut") {
        response.write(answer([]).split("event: message_delta")[0]);
        setTimeout(() => response.destroy(), 50);
        return;
      }
      response.end(answer(next));
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  vi.stubEnv("ANTHROPIC_BASE_URL", `http://127.0.0.1:${port}`);
  vi.stubEnv("ANTHROPIC_API_KEY", "test");
}, 30_000);

afterAll(() => {
  vi.unstubAllEnvs();
  server.close();
});

beforeEach(() => {
  requests = [];
});

const url = "knowledge://policies/vendor-onboarding";
const finding = { claim: "Finance checks.", source: "Vendor onboarding" };
const whole = () => [
  [shared("read_url", { url }), shared("save_finding", finding)],
  [shared("write_report", { report: "Finance checks first." })],
  [{ type: "text" as const, text: "Done." }],
];

it("offers the model only the 4 shared tools, the shared prompt and the question", async () => {
  script = whole();
  await researchOnClaude("What do vendors need?");

  expect(requests).toHaveLength(3);
  for (const { tools } of requests) {
    expect(tools?.map(({ name }) => name).sort()).toEqual([
      "mcp__research__read_url",
      "mcp__research__save_finding",
      "mcp__research__search",
      "mcp__research__write_report",
    ]);
  }
  expect(JSON.stringify(requests[0].system)).toContain(
    JSON.stringify(researchPrompt).slice(1, -1),
  );
  const said = JSON.stringify(requests[0].messages);
  expect(said).toContain("What do vendors need?");
  // Neither this repository's instructions nor the person's Claude memory.
  expect(said).not.toMatch(/MEMORY\.md|CLAUDE\.md|AGENTS\.md/);
  expect(said).not.toContain(process.cwd());
}, 30_000);

it("gives each run its own result and hook log", async () => {
  script = whole();
  const first = await researchOnClaude("What do vendors need?");
  requests = [];
  const second = await researchOnClaude("What do vendors need?");

  const names = ["read_url", "save_finding", "write_report"];
  for (const result of [first, second]) {
    expect(result.report).toBe("Finance checks first.");
    expect(result.findings).toEqual([finding]);
    expect(result.toolCalls.map(({ name }) => name)).toEqual(names);
    expect(result.hookLog).toHaveLength(3);
    expect(result.hookLog.map(({ name }) => name)).toEqual(names);
    expect(result.hookLog[0].input).toEqual({ url });
    expect(result.usage).toEqual({
      modelCalls: 3,
      inputTokens: 1_500,
      outputTokens: 150,
      cacheReadTokens: 1_200,
      cacheWriteTokens: 0,
    });
    expect(result.dollars).toBeCloseTo(
      dollarsOf(
        researchModel,
        Array(3).fill({
          inputTokens: 500,
          outputTokens: 50,
          cacheReadTokens: 400,
          cacheWriteTokens: 0,
        }),
      ),
      12,
    );
  }
}, 30_000);

it("logs the calls the SDK refuses itself as failed, once each", async () => {
  script = [
    [
      call("Bash", { command: "ls" }),
      shared("search", { query: "" }),
      shared("read_url", { url: "knowledge://no/such" }),
    ],
    ...whole(),
  ];
  const { toolCalls, report } = await researchOnClaude("What do vendors need?");

  expect(report).toBe("Finance checks first.");
  expect(toolCalls.filter(({ failed }) => failed)).toHaveLength(3);
  expect(toolCalls).toContainEqual({
    name: "Bash",
    input: { command: "ls" },
    result: expect.stringContaining("No such tool"),
    failed: true,
  });
  expect(toolCalls).toContainEqual({
    name: "search",
    input: { query: "" },
    result: expect.stringContaining("validation"),
    failed: true,
  });
  expect(toolCalls.filter(({ name }) => name === "read_url")).toHaveLength(2);
}, 30_000);

it("stops at 12 model calls, and still says what it spent", async () => {
  script = [[shared("search", { query: "vendor" })]];
  const result = await researchOnClaude("What do vendors need?");
  expect(requests).toHaveLength(maxModelCalls);
  expect(result.report).toBeUndefined();
  expect(result.usage.modelCalls).toBe(maxModelCalls);
  expect(result.dollars).toBeGreaterThan(0);
}, 30_000);

it("counts the calls the SDK adds by itself toward the 12", async () => {
  // The SDK asks again after an empty answer, and doesn't call that a turn.
  script = [
    ...Array.from({ length: 11 }, () => [
      shared("search", { query: "vendor" }),
    ]),
    [],
    [{ type: "text", text: "Done." }],
  ];
  const result = await researchOnClaude("What do vendors need?");
  expect(result.report).toBeUndefined();
  expect(result.usage.modelCalls).toBe(maxModelCalls);
  // At most one more is sent before the process is killed.
  await new Promise((done) => setTimeout(done, 200));
  expect(requests.length).toBeLessThanOrEqual(maxModelCalls + 1);
}, 30_000);

it("stops at 12 when an earlier empty answer put the SDK's own count behind", async () => {
  const lookUp = () => [shared("search", { query: "vendor" })];
  script = [
    lookUp(),
    [],
    ...Array.from({ length: 9 }, lookUp),
    [...lookUp(), call("Bash", { command: "ls" })],
  ];
  const result = await researchOnClaude("What do vendors need?");
  expect(result.usage.modelCalls).toBe(maxModelCalls);
  // The 12th call's tool still runs, as on the other frameworks.
  expect(result.toolCalls).toHaveLength(maxModelCalls);
  expect(result.toolCalls.filter(({ failed }) => failed)).toHaveLength(1);
  await new Promise((done) => setTimeout(done, 200));
  expect(requests).toHaveLength(maxModelCalls);
}, 30_000);

it("traces a call that was cut off as failed, and doesn't count it", async () => {
  await query("delete from traces");
  script = ["cut", ...whole()];
  const result = await researchOnClaude("What do vendors need?");
  expect(result.report).toBe("Finance checks first.");
  expect(result.usage.modelCalls).toBe(3);
  const rows = await query("select ok from traces order by ok");
  expect(rows.map(({ ok }) => ok)).toEqual([false, true, true, true]);
}, 30_000);

it("saves every model call in traces, with its tokens and dollars", async () => {
  await query("delete from traces");
  script = whole();
  const result = await withTrace({ tenant: "terminal" }, () =>
    researchOnClaude("What do vendors need?"),
  );
  const rows = await query<{ dollars: number }>(
    "select tenant, prompt, input, output, cached, ok, dollars::float8 as dollars from traces",
  );
  expect(rows).toHaveLength(3);
  for (const row of rows) {
    expect(row).toMatchObject({
      tenant: "terminal",
      prompt: "workbot/research-claude@1",
      input: 500,
      output: 50,
      cached: 400,
      ok: true,
    });
  }
  const total = rows.reduce((sum, { dollars }) => sum + dollars, 0);
  expect(total).toBeCloseTo(result.dollars, 9);
}, 30_000);
