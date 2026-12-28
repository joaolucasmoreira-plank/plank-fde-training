// A client for any MCP server: connects over the transport it's given, lists
// the server's tools and calls them. src/lib/github.ts connects it to GitHub.

import {
  Client,
  StreamableHTTPClientTransport,
  type Tool,
  type Transport,
} from "@modelcontextprotocol/client";

/** How long a server may take to end its session, in milliseconds. */
const endSessionMs = 3_000;

/** An open connection to an MCP server. */
export type Connection = {
  tools: readonly Tool[];
  /** The text the tool answers with. Throws the server's message when the tool fails. */
  call(name: string, args?: Record<string, unknown>): Promise<string>;
  close(): Promise<void>;
};

/** Opens a connection. Whoever opens it closes it: `withConnection` does both. */
export async function connect(transport: Transport): Promise<Connection> {
  const client = new Client({ name: "workbot", version: "1.0.0" });
  const close = async () => {
    // The client doesn't end the session an HTTP server opened. If ending it
    // fails or hangs, the server drops it on its own.
    if (transport instanceof StreamableHTTPClientTransport) {
      await Promise.race([
        transport.terminateSession().catch(() => {}),
        new Promise((resolve) => setTimeout(resolve, endSessionMs).unref()),
      ]);
    }
    await client.close();
  };
  try {
    await client.connect(transport);
    const { tools } = await client.listTools();
    return {
      tools,
      async call(name, args = {}) {
        const answer = await client.callTool({ name, arguments: args });
        const text = answer.content
          .flatMap((part) => (part.type === "text" ? [part.text] : []))
          .join("\n");
        if (answer.isError) throw new Error(text || `The tool ${name} failed.`);
        return text;
      },
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}

/** Runs `fn` on a new connection, and closes it even when `fn` throws. */
export async function withConnection<T>(
  transport: Transport,
  fn: (connection: Connection) => Promise<T>,
): Promise<T> {
  const connection = await connect(transport);
  try {
    return await fn(connection);
  } finally {
    await connection.close();
  }
}
