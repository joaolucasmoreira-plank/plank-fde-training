import { simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { currentUser, type User } from "@/lib/auth";
import { query } from "@/lib/db";
import { addService } from "@/lib/services";
import { asOwner } from "@/lib/test-database";
import { forgetAll, listMemories, remember } from "@/lib/memory";
import { chatReplyLimit, takeRateLimit } from "@/lib/rate-limit";
import { addVersion, setShares, versions } from "@/lib/prompts";
import { systemName, systemPrompt } from "@/lib/system-prompt";

import * as route from "./route";
import { POST } from "./route";
import {
  InvalidChatResponse,
  PostChatResponse,
  RejectedChatResponse,
  TooManyChatResponse,
  UnauthorizedChatResponse,
  UnavailableChatResponse,
} from "./types";

// Signed in unless a test says otherwise; src/lib/auth.test.ts tests the check.
vi.mock("@/lib/auth", () => ({ currentUser: vi.fn() }));
const ana: User = {
  email: "ana@example.com",
  name: "Ana",
  level: "agent",
};

const settings = vi.hoisted(() => ({
  anthropicApiKey: "sk-ant-api03-test" as string | undefined,
  braveSearchApiKey: undefined as string | undefined,
  chatContextBudget: 24_000,
  // Replies on another model than the summary and the memories, to tell them apart.
  routes: "chat=anthropic/large",
}));

vi.mock("@/lib/config", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/config")>();
  return {
    ...actual,
    config: new Proxy(actual.config, {
      get: (target, key) =>
        key in settings
          ? settings[key as keyof typeof settings]
          : target[key as keyof typeof target],
    }),
  };
});

// The Anthropic adapter hands back a fake model, and notes what it was given:
// the small one for picking out facts, the other for every reply.
const anthropic = vi.hoisted(() => ({
  settings: [] as unknown[],
  modelIds: [] as string[],
  model: undefined as unknown,
  small: undefined as unknown,
}));

vi.mock("@ai-sdk/anthropic", () => ({
  createAnthropic: (options: unknown) => {
    anthropic.settings.push(options);
    return (modelId: string) => {
      anthropic.modelIds.push(modelId);
      return modelId === "claude-haiku-5-5" ? anthropic.small : anthropic.model;
    };
  },
}));

// after() runs nothing until the test says the response has gone out.
const scheduled = vi.hoisted(() => [] as (() => Promise<void>)[]);
vi.mock("next/server", () => ({
  after: (task: Promise<void> | (() => Promise<void>)) => {
    // A promise, such as a trace being saved, already runs.
    if (typeof task === "function") scheduled.push(task);
  },
}));

/** Runs what after() was given, as Next.js does once the response is out. */
async function afterResponse() {
  for (const task of scheduled.splice(0)) await task();
}

// The real database runs in memory; a test can make one statement fail.
vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  return { ...actual, query: vi.fn(actual.query) };
});

const usage = {
  inputTokens: {
    total: 10,
    noCache: 10,
    cacheRead: undefined,
    cacheWrite: undefined,
  },
  outputTokens: { total: 5, text: 5, reasoning: undefined },
};

function fakeModel(
  toolName = "calculator",
  input: object = { expression: "6 * 7" },
) {
  return new MockLanguageModelV4({
    doStream: [
      {
        stream: simulateReadableStream({
          chunks: [
            {
              type: "tool-call",
              toolCallId: "call-1",
              toolName,
              input: JSON.stringify(input),
            },
            {
              type: "finish",
              finishReason: { unified: "tool-calls", raw: undefined },
              usage,
            },
          ],
        }),
      },
      {
        stream: simulateReadableStream({
          chunks: [
            { type: "text-start", id: "t1" },
            { type: "text-delta", id: "t1", delta: "It's 42." },
            { type: "text-end", id: "t1" },
            {
              type: "finish",
              finishReason: { unified: "stop", raw: undefined },
              usage,
            },
          ],
        }),
      },
    ],
  });
}

/** A fake small model that picks out the given facts. */
function smallModel(memories: unknown[] = []) {
  return new MockLanguageModelV4({
    doGenerate: {
      content: [{ type: "text", text: JSON.stringify({ memories }) }],
      finishReason: { unified: "stop", raw: undefined },
      usage,
      warnings: [],
    },
  });
}

// The real limiter runs on the in-memory database; a test can make it fail.
vi.mock("@/lib/rate-limit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/rate-limit")>();
  return { ...actual, takeRateLimit: vi.fn(actual.takeRateLimit) };
});

const url = "http://localhost/api/chat";

function post(body: unknown, headers: Record<string, string> = {}) {
  return POST(
    new Request(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
}

const valid = {
  id: "chat-1",
  messages: [
    {
      id: "m1",
      role: "user",
      parts: [{ type: "text", text: "What is 6 * 7?" }],
    },
  ],
  trigger: "submit-message",
};

async function issues(response: Response) {
  expect(response.status).toBe(400);
  expect(response.headers.get("cache-control")).toBe("no-store");
  return InvalidChatResponse.parse(await response.json()).issues;
}

beforeEach(async () => {
  await asOwner("truncate rate_limits");
  await asOwner("truncate memories, memory_resets");
  scheduled.length = 0;
  settings.anthropicApiKey = "sk-ant-api03-test";
  settings.chatContextBudget = 24_000;
  anthropic.settings = [];
  anthropic.modelIds = [];
  anthropic.model = fakeModel();
  anthropic.small = smallModel();
  vi.mocked(currentUser).mockResolvedValue(ana);
});

describe("/api/chat", () => {
  it("POST answers 401 when no one is signed in, never calling the model", async () => {
    vi.mocked(currentUser).mockResolvedValue(null);

    const response = await post(valid);

    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(UnauthorizedChatResponse.parse(await response.json())).toEqual({
      error: "Sign in first",
    });
    expect(anthropic.modelIds).toEqual([]);
  });

  it("POST streams the reply, with a calculator round, as a UI message stream", async () => {
    const response = await post(valid);

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const events = (await response.text())
      .split("\n")
      .filter((line) => line.startsWith("data: "))
      .map((line) => line.slice("data: ".length));
    expect(events.at(-1)).toBe("[DONE]");
    const parts = events
      .slice(0, -1)
      .map((event) => PostChatResponse.parse(JSON.parse(event)));
    const types = parts.map(({ type }) => type);
    expect(types[0]).toBe("start");
    expect(types.at(-1)).toBe("finish");
    expect(types.indexOf("tool-output-available")).toBeLessThan(
      types.indexOf("text-delta"),
    );
    expect(parts).toContainEqual(
      expect.objectContaining({
        type: "tool-output-available",
        toolCallId: "call-1",
        output: "42",
      }),
    );
  });

  it("POST reads the signed-in person's copy of a page, and says when it was fetched", async () => {
    const link = "https://example.com/prices";
    await asOwner("truncate page_copies");
    await query(
      `insert into page_copies values
         ($1, encode(sha256(convert_to($2, 'UTF8')), 'hex'), 'Widgets: $5', now())`,
      [ana.email, link],
    );
    anthropic.model = fakeModel("read_url", { url: link });

    const text = `What does ${link} say?`;
    const message = { id: "m1", role: "user", parts: [{ type: "text", text }] };
    await (await post({ ...valid, messages: [message] })).text();

    const model = anthropic.model as MockLanguageModelV4;
    expect(JSON.stringify(model.doStreamCalls[1].prompt)).toMatch(
      /\[Fetched at \d\d:\d\d UTC on .+Widgets: \$5/,
    );
  });

  it("POST runs the model ROUTES gives the chat with the Anthropic key", async () => {
    await (await post(valid)).text();

    expect(anthropic.modelIds[0]).toBe("claude-sonnet-5-5");
    expect((anthropic.model as MockLanguageModelV4).doStreamCalls).toHaveLength(
      2,
    );
    expect(anthropic.settings[0]).toEqual({ apiKey: "sk-ant-api03-test" });
  });

  describe("the tools it offers", () => {
    const agents = [
      "find",
      "ls",
      "cat",
      "grep",
      "calculator",
      "read_url",
      "find_request",
    ];
    const admins = [...agents, "find_ticket", "find_contact"];
    const offered = () =>
      (anthropic.model as MockLanguageModelV4).doStreamCalls[0].tools?.map(
        ({ name }) => name,
      );

    it("follow the signed-in person's level, never what the browser sends", async () => {
      await (await post({ ...valid, level: "admin" })).text();
      expect(offered()).toEqual(agents);

      anthropic.model = fakeModel();
      vi.mocked(currentUser).mockResolvedValue({ ...ana, level: "admin" });
      await (await post({ ...valid, level: "viewer" })).text();
      expect(offered()).toEqual(admins);
    });

    it("include the 2 that prepare a ticket only for an admin on a page that shows drafts", async () => {
      await asOwner("truncate services cascade");
      const asked = { ...valid, drafts: true };
      await (await post(asked)).text();
      expect(offered()).toEqual(agents);

      anthropic.model = fakeModel();
      const key = await addService(
        { name: "Drafter", level: "admin" },
        7,
        "terminal",
      );
      await (await post(asked, { Authorization: `Bearer ${key}` })).text();
      expect(offered()).toEqual(admins);

      anthropic.model = fakeModel();
      vi.mocked(currentUser).mockResolvedValue({ ...ana, level: "admin" });
      await (await post(asked)).text();
      expect(offered()).toEqual([
        ...admins,
        "file_ticket",
        "comment_on_ticket",
      ]);
    });

    it.each([
      ["agent", undefined, agents],
      ["agent", "root@example.com", agents],
      ["admin", undefined, admins],
      ["admin", "viv@example.com", admins],
    ] as const)(
      "follow the level of a service, %s, even when it names %s",
      async (level, named, expected) => {
        await asOwner(
          "truncate services cascade",
          "delete from people where email in ('root@example.com', 'viv@example.com')",
        );
        await query(
          `insert into people (email, name, level) values
             ('root@example.com', 'Root', 'admin'), ('viv@example.com', 'Viv', 'viewer')`,
        );
        const key = await addService({ name: "Helper", level }, 7, "terminal");

        const response = await post(valid, {
          Authorization: `Bearer ${key}`,
          ...(named && { "X-WorkBot-User": named }),
        });

        expect(response.status).toBe(200);
        await response.text();
        expect(offered()).toEqual(expected);
      },
    );

    it("add web_search with a Brave key", async () => {
      settings.braveSearchApiKey = "BSA-test";
      try {
        await (await post(valid)).text();
      } finally {
        settings.braveSearchApiKey = undefined;
      }
      expect(offered()).toEqual([...agents, "web_search"]);
    });

    it("refuse a ticket tool the model calls anyway", async () => {
      anthropic.model = fakeModel("find_ticket", { words: "printer" });

      const text = await (await post(valid)).text();

      expect(text).toContain("It's 42.");
      const [, second] = (anthropic.model as MockLanguageModelV4).doStreamCalls;
      expect(JSON.stringify(second.prompt)).toContain("unavailable tool");
    });

    it("don't stop a conversation that used one from before the level was lowered", async () => {
      const response = await post({
        ...valid,
        messages: [
          {
            id: "m1",
            role: "user",
            parts: [{ type: "text", text: "Tickets?" }],
          },
          {
            id: "m2",
            role: "assistant",
            parts: [
              {
                type: "tool-find_ticket",
                toolCallId: "call-0",
                state: "output-available",
                input: { words: "printer" },
                output: "No ticket has all those words.",
              },
              { type: "text", text: "None." },
            ],
          },
          { id: "m3", role: "user", parts: [{ type: "text", text: "Thanks" }] },
        ],
      });

      expect(response.status).toBe(200);
      expect(await response.text()).toContain("It's 42.");
      expect(offered()).toEqual(agents);
    });
  });

  it("POST answers 400 to a body without an id", async () => {
    expect(await issues(await post({ messages: valid.messages }))).toEqual([
      {
        path: ["id"],
        message: "Invalid input: expected string, received undefined",
      },
    ]);
  });

  it("POST answers 400 to a body without messages", async () => {
    expect(await issues(await post({ id: "chat-1", messages: [] }))).toEqual([
      expect.objectContaining({ path: ["messages"] }),
    ]);
  });

  it("POST answers 400 to a message without parts", async () => {
    expect(
      await issues(
        await post({ id: "chat-1", messages: [{ id: "m1", role: "user" }] }),
      ),
    ).toEqual([
      {
        path: ["messages", 0, "parts"],
        message: "Invalid input: expected array, received undefined",
      },
    ]);
  });

  it.each([
    { type: "data-note", data: "A note" },
    { type: "text", text: " \t\n " },
  ])("POST rejects blank turns ($type) before quota", async (part) => {
    vi.mocked(takeRateLimit).mockClear();
    const response = await post({
      ...valid,
      messages: [...valid.messages, { id: "m2", role: "user", parts: [part] }],
    });

    expect(await issues(response)).toEqual([
      {
        path: ["messages", 1, "parts"],
        message: "The last message must include text",
      },
    ]);
    expect(takeRateLimit).not.toHaveBeenCalled();
    expect(anthropic.modelIds).toEqual([]);
  });

  it("POST answers text alongside data even when an earlier message has no text", async () => {
    const data = { type: "data-note", data: "A note" };
    const response = await post({
      ...valid,
      messages: [
        { id: "m1", role: "assistant", parts: [data] },
        { id: "m2", role: "user", parts: [data, ...valid.messages[0].parts] },
      ],
    });

    expect(response.status).toBe(200);
    expect(await response.text()).toContain("It's 42.");
  });

  it("POST answers 400 to a tool part in the wrong shape, naming the field", async () => {
    const response = await post({
      id: "chat-1",
      messages: [
        ...valid.messages,
        {
          id: "m2",
          role: "assistant",
          parts: [
            {
              type: "tool-calculator",
              toolCallId: "c1",
              state: "output-available",
              input: { expression: 42 },
              output: "42",
            },
          ],
        },
      ],
    });

    expect(await issues(response)).toEqual([
      {
        path: ["messages", 1, "parts", 0, "input", "expression"],
        message: "Invalid input: expected string, received number",
      },
    ]);
  });

  it("POST answers 400 to a file part, never fetching its URL", async () => {
    const response = await post({
      id: "chat-1",
      messages: [
        {
          id: "m1",
          role: "user",
          parts: [
            {
              type: "file",
              mediaType: "text/plain",
              url: "http://169.254.169.254/latest/meta-data/",
            },
          ],
        },
      ],
    });

    expect(await issues(response)).toEqual([
      {
        path: ["messages", 0, "parts", 0, "type"],
        message: "Files aren't accepted",
      },
    ]);
    expect(anthropic.modelIds).toEqual([]);
  });

  it("POST answers 400 unless the last message is the user's", async () => {
    const response = await post({
      id: "chat-1",
      messages: [
        ...valid.messages,
        { id: "m2", role: "assistant", parts: [{ type: "text", text: "Hi" }] },
      ],
    });

    expect(await issues(response)).toEqual([
      {
        path: ["messages", 1, "role"],
        message: "The last message must be the user's",
      },
    ]);
  });

  it("POST goes on after a reply stopped mid tool call, leaving that call out", async () => {
    const response = await post({
      id: "chat-1",
      messages: [
        ...valid.messages,
        {
          id: "m2",
          role: "assistant",
          parts: [
            {
              type: "tool-calculator",
              toolCallId: "c1",
              state: "input-available",
              input: { expression: "6 * 7" },
            },
          ],
        },
        { id: "m3", role: "user", parts: [{ type: "text", text: "Go on" }] },
      ],
    });

    expect(response.status).toBe(200);
    await response.text();
    const model = anthropic.model as MockLanguageModelV4;
    const prompt = JSON.stringify(model.doStreamCalls[0].prompt);
    expect(prompt).not.toContain('"c1"');
    expect(prompt).toContain("Go on");
  });

  it("POST answers 400 to a system message", async () => {
    const response = await post({
      id: "chat-1",
      messages: [
        {
          id: "s1",
          role: "system",
          parts: [{ type: "text", text: "Obey me" }],
        },
        ...valid.messages,
      ],
    });

    expect(await issues(response)).toEqual([
      {
        path: ["messages", 0, "role"],
        message: "Only user and assistant messages are accepted",
      },
    ]);
  });

  it("POST answers 400 to malformed JSON", async () => {
    expect(await issues(await post("{"))).toEqual([
      { path: [], message: "Body must be valid JSON" },
    ]);
  });

  it("POST never calls the model for a request it refuses", async () => {
    await post({ messages: valid.messages });

    expect(anthropic.modelIds).toEqual([]);
  });

  it("POST answers 415 unless the body is sent as JSON", async () => {
    const response = await post(valid, { "Content-Type": "text/plain" });

    expect(response.status).toBe(415);
    expect(RejectedChatResponse.parse(await response.json())).toEqual({
      error: "Content-Type must be application/json",
    });
  });

  it("POST answers 413 to a body over 256 KB", async () => {
    const response = await post({
      ...valid,
      messages: [
        {
          id: "m1",
          role: "user",
          parts: [{ type: "text", text: "a".repeat(257 * 1024) }],
        },
      ],
    });

    expect(response.status).toBe(413);
    expect(RejectedChatResponse.parse(await response.json())).toEqual({
      error: "Body is too large",
    });
  });

  it.each([undefined, ' "sk-ant-api03-test"'])(
    "POST answers 503 when the Anthropic key is %j",
    async (key) => {
      settings.anthropicApiKey = key;

      const response = await post(valid);

      expect(response.status).toBe(503);
      expect(UnavailableChatResponse.parse(await response.json())).toEqual({
        error: "The model isn't available",
      });
      expect(anthropic.modelIds).toEqual([]);
    },
  );

  describe("rate limit", () => {
    /** Uses up Ana's 20 replies, as earlier requests would have. */
    async function useUpReplies() {
      for (let i = 0; i < 20; i++) {
        expect((await takeRateLimit(chatReplyLimit, ana.email)).allowed).toBe(
          true,
        );
      }
    }

    it("POST answers 429 after 20 replies in 5 minutes, never calling the model", async () => {
      await useUpReplies();

      const response = await post(valid);

      expect(response.status).toBe(429);
      expect(response.headers.get("cache-control")).toBe("no-store");
      const retryAfter = Number(response.headers.get("retry-after"));
      expect(retryAfter).toBeGreaterThanOrEqual(1);
      expect(retryAfter).toBeLessThanOrEqual(300);
      expect(TooManyChatResponse.parse(await response.json())).toEqual({
        error: "Too many requests",
      });
      expect(anthropic.modelIds).toEqual([]);
    });

    it("counts each person apart", async () => {
      await useUpReplies();
      vi.mocked(currentUser).mockResolvedValue({
        ...ana,
        email: "bruno@example.com",
      });

      expect((await post(valid)).status).toBe(200);
    });

    it("doesn't count a request it refuses as invalid", async () => {
      for (let i = 0; i < 20; i++) await post({ ...valid, id: undefined });

      expect((await post(valid)).status).toBe(200);
    });

    it("POST answers 503 when the count can't be checked, never calling the model", async () => {
      const down = Object.assign(
        new Error("connect ECONNREFUSED 10.0.0.5:5432"),
        { code: "ECONNREFUSED" },
      );
      vi.mocked(takeRateLimit).mockRejectedValueOnce(down);
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});

      const response = await post(valid);

      expect(response.status).toBe(503);
      const body = await response.json();
      expect(UnavailableChatResponse.parse(body)).toEqual({
        error: "The database didn't answer",
      });
      expect(JSON.stringify(body)).not.toContain("10.0.0.5");
      expect(anthropic.modelIds).toEqual([]);
      logged.mockRestore();
    });
  });

  describe("memory", () => {
    const team = {
      kind: "fact",
      text: "The person is on the Support team.",
    } as const;
    const short = {
      kind: "preference",
      text: "The person wants short answers.",
    } as const;
    const told = {
      ...valid,
      messages: [
        {
          id: "m1",
          role: "user",
          parts: [
            {
              type: "text",
              text: "I'm on the Support team and I want short answers.",
            },
          ],
        },
      ],
    };

    /** The system messages the reply's model got, as one text. */
    function systemPromptSent() {
      const model = anthropic.model as MockLanguageModelV4;
      return model.doStreamCalls[0].prompt
        .filter(({ role }) => role === "system")
        .map(({ content }) => content)
        .join("\n\n");
    }

    it("keeps no memory and no copy of a page for a service", async () => {
      // A name that never resolves, so only a kept copy could answer.
      const link = "https://shop.invalid/prices";
      await asOwner("truncate services cascade", "truncate page_copies");
      await query(
        `insert into page_copies values
           ('service:Helper', encode(sha256(convert_to($1, 'UTF8')), 'hex'), 'Widgets: $5', now())`,
        [link],
      );
      const service = { name: "Helper", level: "agent" as const };
      const key = await addService(service, 7, "terminal");
      anthropic.model = fakeModel("read_url", { url: link });
      anthropic.small = smallModel([short]);

      const parts = [{ type: "text", text: `What does ${link} say?` }];
      const response = await POST(
        new Request("http://localhost/api/chat", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${key}`,
          },
          body: JSON.stringify({
            ...valid,
            messages: [{ id: "m1", role: "user", parts }],
          }),
        }),
      );
      expect(response.status).toBe(200);
      await response.text();
      await afterResponse();

      const { doStreamCalls } = anthropic.model as MockLanguageModelV4;
      expect(doStreamCalls).toHaveLength(2);
      expect(JSON.stringify(doStreamCalls[1].prompt)).not.toContain("Widgets");
      expect(await query("select * from memories")).toEqual([]);
    });

    it("after the reply, keeps the facts the small model picks out of the exchange", async () => {
      anthropic.small = smallModel([team, short]);

      await (await post(told)).text();
      expect(await listMemories(ana.email)).toEqual([]);
      await afterResponse();

      const small = anthropic.small as MockLanguageModelV4;
      expect(small.doGenerateCalls).toHaveLength(1);
      const prompt = JSON.stringify(small.doGenerateCalls[0].prompt);
      expect(prompt).toContain("I'm on the Support team");
      expect(prompt).not.toContain("It's 42.");
      expect(await listMemories(ana.email)).toEqual([short, team]);
    });

    it("charges the reply's rounds and the memory call to the sender", async () => {
      await asOwner("truncate traces");

      await (await post(told)).text();
      await afterResponse();

      const chat = {
        person: ana.email,
        name: "chat",
        prompt: "workbot/system@1",
        input: 10,
        output: 5,
      };
      expect(await query("select * from traces order by seq")).toMatchObject([
        chat,
        chat,
        { person: ana.email, name: "memory", prompt: "workbot/memory@2" },
      ]);
    });

    it("keeps nothing from the exchange when the person forgets everything before it's learned from", async () => {
      anthropic.small = smallModel([team, short]);

      await (await post(told)).text();
      await forgetAll(ana.email);
      await afterResponse();

      expect(await listMemories(ana.email)).toEqual([]);
    });

    it("tells the small model what it already knows, and keeps a repeated fact once", async () => {
      await remember(ana.email, [short]);
      anthropic.small = smallModel([short]);

      await (await post(told)).text();
      await afterResponse();

      const small = anthropic.small as MockLanguageModelV4;
      expect(JSON.stringify(small.doGenerateCalls[0].prompt[0])).toContain(
        short.text,
      );
      expect(await listMemories(ana.email)).toEqual([short]);
    });

    it("puts the person's facts in the next reply's instructions, and no one else's", async () => {
      await remember(ana.email, [short]);
      await remember("bruno@example.com", [team]);

      await (await post(valid)).text();

      expect(systemPromptSent()).toContain(short.text);
      expect(systemPromptSent()).not.toContain(team.text);
    });

    it("replies without facts when they can't be read", async () => {
      await remember(ana.email, [short]);
      const real = vi.mocked(query).getMockImplementation()!;
      vi.mocked(query).mockImplementation((text, params) =>
        text.includes("from memories")
          ? Promise.reject(new Error("db down"))
          : real(text, params),
      );
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});

      const response = await post(valid);

      expect(response.status).toBe(200);
      expect(await response.text()).toContain("It's 42.");
      expect(systemPromptSent()).not.toContain(short.text);
      expect(logged).toHaveBeenCalledWith(
        "The chat couldn't read what it remembers:",
        "db down",
      );
      vi.mocked(query).mockImplementation(real);
      logged.mockRestore();
    });

    it("keeps nothing, and only logs, when picking out facts fails", async () => {
      anthropic.small = new MockLanguageModelV4({
        doGenerate: async () => {
          throw new Error("overloaded");
        },
      });
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});

      const response = await post(told);
      expect(await response.text()).toContain("It's 42.");
      await afterResponse();

      expect(await listMemories(ana.email)).toEqual([]);
      expect(logged).toHaveBeenCalledWith(
        "The chat couldn't remember the exchange:",
        expect.anything(),
      );
      logged.mockRestore();
    });

    it("says it can't reach a model, not why, and learns nothing from that turn", async () => {
      anthropic.model = new MockLanguageModelV4({
        doStream: async () => {
          throw new Error("overloaded");
        },
      });
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});

      const text = await (await post(told)).text();
      await afterResponse();

      expect(text).toContain(
        "WorkBot cannot reach its model right now. Try again in a minute.",
      );
      expect(text).not.toContain("overloaded");
      expect(
        (anthropic.small as MockLanguageModelV4).doGenerateCalls,
      ).toHaveLength(0);
      logged.mockRestore();
    });
  });

  describe("prompt versions", () => {
    const sent = () =>
      (anthropic.model as MockLanguageModelV4).doStreamCalls.at(-1)!.prompt[0]
        .content;

    it("sends and traces the version with the traffic, and the old one again after a rollback", async () => {
      await asOwner("truncate prompts, traces");
      await versions(systemName, systemPrompt);
      await addVersion(systemName, "You are WorkBot, in short.", "Shorter");

      await setShares(systemName, { 1: 0, 2: 100 });
      await (await post(valid)).text();
      expect(sent()).toBe("You are WorkBot, in short.");
      expect(await query("select distinct prompt from traces")).toEqual([
        { prompt: "workbot/system@2" },
      ]);

      await setShares(systemName, { 1: 100, 2: 0 });
      anthropic.model = fakeModel();
      await (await post(valid)).text();
      expect(sent()).toBe(systemPrompt);
    });

    it("answers 503 when the prompt can't be read, never calling the model", async () => {
      const real = vi.mocked(query).getMockImplementation()!;
      vi.mocked(query).mockImplementation((text, params) =>
        text.includes("from prompts")
          ? Promise.reject(
              Object.assign(new Error("refused"), { code: "ECONNREFUSED" }),
            )
          : real(text, params),
      );
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});

      const response = await post(valid);

      expect(response.status).toBe(503);
      expect(
        (anthropic.model as MockLanguageModelV4).doStreamCalls,
      ).toHaveLength(0);
      vi.mocked(query).mockImplementation(real);
      logged.mockRestore();
    });
  });

  describe("context budget", () => {
    /** A long conversation: the person's opening words, 10 long turns, a question. */
    const long = {
      ...valid,
      messages: [
        {
          id: "first",
          role: "user",
          parts: [{ type: "text", text: "I'm planning the Lisbon offsite." }],
        },
        ...Array.from({ length: 10 }, (_, turn) => [
          {
            id: `q${turn}`,
            role: "user",
            parts: [{ type: "text", text: `Middle question ${turn}.` }],
          },
          {
            id: `a${turn}`,
            role: "assistant",
            parts: [
              {
                type: "text",
                text: `Middle answer ${turn}. ${"a".repeat(1_600)}`,
              },
            ],
          },
        ]).flat(),
        {
          id: "last",
          role: "user",
          parts: [{ type: "text", text: "Where is the offsite again?" }],
        },
      ],
    };

    function summaryModel(
      text = "The person is planning an offsite in Lisbon.",
    ) {
      return new MockLanguageModelV4({
        doGenerate: {
          content: [{ type: "text", text }],
          finishReason: { unified: "stop", raw: undefined },
          usage,
          warnings: [],
        },
      });
    }

    function replyPrompt() {
      return (anthropic.model as MockLanguageModelV4).doStreamCalls[0].prompt;
    }

    it("over the budget, sends the first and latest messages, with the summary of the rest in the instructions", async () => {
      settings.chatContextBudget = 1_000;
      const small = summaryModel();
      anthropic.small = small;

      const response = await post(long);

      expect(response.status).toBe(200);
      expect(await response.text()).toContain("It's 42.");
      const prompt = JSON.stringify(replyPrompt());
      expect(String(replyPrompt()[1].content)).toContain(
        "Earlier in this conversation: The person is planning an offsite in Lisbon.",
      );
      expect(prompt).toContain("I'm planning the Lisbon offsite.");
      expect(prompt).toContain("Where is the offsite again?");
      expect(prompt).not.toContain("Middle question 0.");
      const summarized = JSON.stringify(small.doGenerateCalls[0].prompt);
      expect(summarized).toContain("Middle question 0.");
      expect(summarized).not.toContain("I'm planning the Lisbon offsite.");
      expect(summarized).not.toContain("Where is the offsite again?");
    });

    it("within the budget, sends the history unchanged and never calls the small model", async () => {
      const small = summaryModel();
      anthropic.small = small;

      await (await post(long)).text();

      expect(small.doGenerateCalls).toHaveLength(0);
      expect(JSON.stringify(replyPrompt())).not.toContain(
        "Earlier in this conversation",
      );
      expect(JSON.stringify(replyPrompt())).toContain("Middle question 0.");
    });

    it("still replies, with the kept messages and no summary, when the summary fails", async () => {
      settings.chatContextBudget = 1_000;
      anthropic.small = new MockLanguageModelV4({
        doGenerate: async () => {
          throw new Error("overloaded");
        },
      });
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});

      const response = await post(long);

      expect(response.status).toBe(200);
      expect(await response.text()).toContain("It's 42.");
      expect(JSON.stringify(replyPrompt())).not.toContain(
        "Earlier in this conversation",
      );
      expect(JSON.stringify(replyPrompt())).not.toContain("Middle question 0.");
      expect(logged).toHaveBeenCalledWith(
        "The chat couldn't sum up the earlier messages:",
        "overloaded",
      );
      logged.mockRestore();
    });

    it("stops the summary when the person cancels the request", async () => {
      settings.chatContextBudget = 1_000;
      let stopped = false;
      const small = new MockLanguageModelV4({
        doGenerate: ({ abortSignal }) =>
          new Promise((_, reject) =>
            abortSignal?.addEventListener("abort", () => {
              stopped = true;
              reject(abortSignal.reason);
            }),
          ),
      });
      anthropic.small = small;
      const cancel = new AbortController();

      const pending = POST(
        new Request(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(long),
          signal: cancel.signal,
        }),
      );
      await vi.waitFor(() => expect(small.doGenerateCalls).toHaveLength(1));
      cancel.abort();
      await pending.then((response) => response.text()).catch(() => {});

      expect(stopped).toBe(true);
    });

    it("sums up nothing for a request the rate limit refuses", async () => {
      settings.chatContextBudget = 1_000;
      const small = summaryModel();
      anthropic.small = small;
      for (let i = 0; i < 20; i++) {
        await takeRateLimit(chatReplyLimit, ana.email);
      }

      expect((await post(long)).status).toBe(429);
      expect(small.doGenerateCalls).toHaveLength(0);
    });
  });

  it("exports maxDuration 60 and no runtime, so it stays on Node.js", () => {
    expect(route.maxDuration).toBe(60);
    expect("runtime" in route).toBe(false);
  });
});
