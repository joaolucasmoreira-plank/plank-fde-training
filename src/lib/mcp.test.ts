import {
  InMemoryTransport,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { McpServer } from "@modelcontextprotocol/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { connect, withConnection } from "./mcp";

let transport: InMemoryTransport;
const closed = vi.fn();

// A server with 2 tools: `echo` answers in 2 text parts with an image between
// them, and `fail` marks its answer as an error.
beforeEach(async () => {
  closed.mockReset();
  const server = new McpServer({ name: "test", version: "1.0.0" });
  server.registerTool(
    "echo",
    { inputSchema: z.object({ text: z.string() }) },
    async ({ text }) => ({
      content: [
        { type: "text", text: "You said:" },
        { type: "image", data: "aGk=", mimeType: "image/png" },
        { type: "text", text },
      ],
    }),
  );
  server.registerTool(
    "fail",
    { inputSchema: z.object({ silent: z.boolean().optional() }) },
    async ({ silent }) => ({
      content: silent ? [] : [{ type: "text", text: "No such ticket." }],
      isError: true,
    }),
  );
  const [client, other] = InMemoryTransport.createLinkedPair();
  await server.connect(other);
  server.server.onclose = closed;
  transport = client;
});

describe("connect", () => {
  it("returns the server's tools", async () => {
    const connection = await connect(transport);

    expect(connection.tools.map(({ name }) => name)).toEqual(["echo", "fail"]);
  });

  it("joins the text parts of an answer", async () => {
    const connection = await connect(transport);

    expect(await connection.call("echo", { text: "hello" })).toBe(
      "You said:\nhello",
    );
  });

  it("throws the server's message when a tool fails", async () => {
    const connection = await connect(transport);

    await expect(connection.call("fail")).rejects.toThrow("No such ticket.");
  });

  it("names the tool when it fails without a message", async () => {
    const connection = await connect(transport);

    await expect(connection.call("fail", { silent: true })).rejects.toThrow(
      "The tool fail failed.",
    );
  });

  it("closes the connection", async () => {
    const connection = await connect(transport);
    expect(closed).not.toHaveBeenCalled();

    await connection.close();

    expect(closed).toHaveBeenCalledOnce();
  });

  it("closes the connection when the tools can't be listed", async () => {
    const send = transport.send.bind(transport);
    vi.spyOn(transport, "send").mockImplementation(async (message, options) => {
      if ("method" in message && message.method === "tools/list") {
        throw new Error("The connection dropped.");
      }
      return send(message, options);
    });

    await expect(connect(transport)).rejects.toThrow("The connection dropped.");

    expect(closed).toHaveBeenCalledOnce();
  });
});

describe("over HTTP", () => {
  // Answers as a server that opens a session, and `end` answers its DELETE.
  function http(end: () => Response | Promise<Response>) {
    const fetch = vi.fn(async (_url: string | URL, init?: RequestInit) => {
      if (init?.method === "DELETE") return end();
      if (init?.method !== "POST") return new Response(null, { status: 405 });
      const { id, method, params } = JSON.parse(String(init.body));
      if (id === undefined) return new Response(null, { status: 202 });
      const result =
        method === "initialize"
          ? {
              protocolVersion: params.protocolVersion,
              capabilities: { tools: {} },
              serverInfo: { name: "test", version: "1.0.0" },
            }
          : { tools: [] };
      return Response.json(
        { jsonrpc: "2.0", id, result },
        { headers: { "mcp-session-id": "session-1" } },
      );
    });
    const transport = new StreamableHTTPClientTransport(
      new URL("https://mcp.example.com/"),
      { fetch },
    );
    const ended = () =>
      fetch.mock.calls
        .filter(([, init]) => init?.method === "DELETE")
        .map(([, init]) => new Headers(init?.headers).get("mcp-session-id"));
    return { transport, ended };
  }

  it("ends the server's session when it closes", async () => {
    const { transport, ended } = http(() => new Response(null));

    await withConnection(transport, async () => {
      expect(ended()).toEqual([]);
    });

    expect(ended()).toEqual(["session-1"]);
  });

  it("keeps the function's error when the session can't be ended", async () => {
    const { transport, ended } = http(
      () => new Response(null, { status: 500 }),
    );

    await expect(
      withConnection(transport, async () => {
        throw new Error("No such ticket.");
      }),
    ).rejects.toThrow("No such ticket.");

    expect(ended()).toEqual(["session-1"]);
  });

  it("stops waiting for a server that never ends the session", async () => {
    vi.useFakeTimers();
    try {
      const { transport, ended } = http(() => new Promise(() => {}));
      const connection = await connect(transport);
      const done = vi.fn();

      const closing = connection.close().then(done);
      await vi.advanceTimersByTimeAsync(2_999);
      expect(done).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await closing;

      expect(ended()).toEqual(["session-1"]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("withConnection", () => {
  it("returns what the function returns, then closes", async () => {
    const text = await withConnection(transport, async ({ call }) => {
      const answer = await call("echo", { text: "hi" });
      expect(closed).not.toHaveBeenCalled();
      return answer;
    });

    expect(text).toBe("You said:\nhi");
    expect(closed).toHaveBeenCalledOnce();
  });

  it("closes when the function throws", async () => {
    await expect(
      withConnection(transport, ({ call }) => call("fail")),
    ).rejects.toThrow("No such ticket.");

    expect(closed).toHaveBeenCalledOnce();
  });
});
