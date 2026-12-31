import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { query } from "./db";
import { sameLink } from "./links";
import { asOwner } from "./test-database";
import { tool } from "./tool";
import {
  calculator,
  limitedReadUrl,
  limitLinks,
  readingTools,
  readUrl,
  saveNoteTool,
  webSearch,
} from "./tools";

// readPage fetches through undici, with its own guarded connection, not the
// global fetch, so its fetch is replaced here to keep the tests offline.
const undiciFetch = vi.hoisted(() => vi.fn());
vi.mock("undici", async (importOriginal) => ({
  ...(await importOriginal<typeof import("undici")>()),
  fetch: undiciFetch,
}));

afterEach(() => {
  vi.unstubAllGlobals();
  undiciFetch.mockReset();
});

describe("the tool sets", () => {
  const names = (braveSearchApiKey: string | null) =>
    readingTools({ braveSearchApiKey, embedder: undefined }).map(
      ({ name }) => name,
    );
  const reading = [
    "find",
    "ls",
    "cat",
    "grep",
    "calculator",
    "read_url",
    "find_request",
    "find_ticket",
    "find_contact",
  ];

  it("only reads, with web_search only with a Brave key", () => {
    expect(names(null)).toEqual(reading);
    expect(names("BSA-test")).toEqual([...reading, "web_search"]);
  });

  it("says when to call each tool", () => {
    for (const { description } of [
      saveNoteTool,
      ...readingTools({ braveSearchApiKey: "BSA-test", embedder: undefined }),
    ]) {
      expect(description).toMatch(/Call it /);
    }
    expect(calculator.description).toContain("Call it for any calculation");
  });
});

const viewer = { level: "viewer" } as const;
const agent = { level: "agent" } as const;

describe("the tools", () => {
  it("calculator answers the result, and throws a clear error", async () => {
    expect(await calculator.run({ expression: "2^3^2" })).toBe("512");
    await expect(calculator.run({ expression: "1/0" })).rejects.toThrow(
      "Division by zero.",
    );
  });

  it("read_url reads the page", async () => {
    undiciFetch.mockImplementation(
      async () =>
        new Response("<p>Hi</p>", { headers: { "content-type": "text/html" } }),
    );

    expect(await readUrl.run({ url: "https://example.com/" })).toMatch(
      /^\[Fetched at .+\n\nHi$/,
    );
    expect(undiciFetch).toHaveBeenCalledTimes(1);
  });

  it("read_url stops reading when its signal fires", async () => {
    undiciFetch.mockImplementation(
      (_: unknown, init?: RequestInit) =>
        new Promise((_, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(init.signal?.reason),
          );
        }),
    );
    const stop = new AbortController();

    const reading = readUrl.run(
      { url: "https://example.com/" },
      { signal: stop.signal },
    );
    stop.abort(new Error("Out of time."));

    await expect(reading).rejects.toThrow("Out of time.");
  });

  it("read_url refuses an internal address", async () => {
    await expect(
      readUrl.run({ url: "http://169.254.169.254/latest/meta-data/" }),
    ).rejects.toThrow("is an internal address");
    expect(undiciFetch).not.toHaveBeenCalled();
  });

  it("web_search answers the results as JSON", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () =>
      Response.json({
        web: {
          results: [{ title: "T", url: "https://e.com", description: "S" }],
        },
      }),
    );
    vi.stubGlobal("fetch", fetch);

    expect(
      JSON.parse(await webSearch("BSA-test").run({ query: "q" }, viewer)),
    ).toEqual([{ title: "T", url: "https://e.com", snippet: "S" }]);
  });

  it("save_note saves the note", async () => {
    await asOwner("truncate notes");

    expect(
      await saveNoteTool.run({ content: "Remember this." }, agent),
    ).toMatch(/^Saved the note \(id [0-9a-f-]{36}\)\.$/);
    expect(await query("select content from notes")).toEqual([
      { content: "Remember this." },
    ]);
  });

  it("web_search passes its signal on to the search", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({}));
    vi.stubGlobal("fetch", fetch);
    const stop = new AbortController();

    await webSearch("BSA-test").run(
      { query: "q" },
      { ...viewer, signal: stop.signal },
    );
    stop.abort();

    expect(fetch.mock.calls[0][1]?.signal?.aborted).toBe(true);
  });

  it("save_note saves nothing once its signal has fired", async () => {
    await asOwner("truncate notes");

    await expect(
      saveNoteTool.run(
        { content: "Too late." },
        { ...agent, signal: AbortSignal.abort(new Error("Out of time.")) },
      ),
    ).rejects.toThrow("Out of time.");
    expect(await query("select content from notes")).toEqual([]);
  });

  it("schemas refuse input that doesn't fit", () => {
    expect(saveNoteTool.input.safeParse({ content: "" }).success).toBe(false);
    expect(calculator.input.safeParse({ expression: 2 }).success).toBe(false);
  });
});

describe("in plain Node, as pnpm chat runs", () => {
  it("loads the tools and saves a note", async () => {
    const script = `
      const { saveNoteTool } = await import("./src/lib/tools.ts");
      const note = { content: "From plain Node." };
      console.log(await saveNoteTool.run(note, { level: "agent" }));
    `;
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [
        "--conditions=react-server",
        "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
        "--input-type=module",
        "--eval",
        script,
      ],
      // It inherits the tests' environment, where DATABASE_URL is memory://.
      { cwd: process.cwd() },
    );

    expect(stdout).toMatch(/^Saved the note \(id [0-9a-f-]{36}\)\.\n$/);
  });
});

describe("limitedReadUrl", () => {
  const allowed = new Set([sameLink("https://example.com/policy")!]);

  it("reads a link in the set, in any of its forms", async () => {
    undiciFetch.mockImplementation(
      async () =>
        new Response("<p>Hi</p>", { headers: { "content-type": "text/html" } }),
    );

    expect(
      await limitedReadUrl(allowed).run({
        url: "https://EXAMPLE.com/policy#top",
      }),
    ).toMatch(/\n\nHi$/);
  });

  it("refuses any other link without fetching it", async () => {
    await expect(
      limitedReadUrl(allowed).run({
        url: "https://example.com/policy?d=the%20conversation",
      }),
    ).rejects.toThrow("Ask the user for the link.");
    await expect(
      limitedReadUrl(allowed).run({ url: "https://example.com/policy/" }),
    ).rejects.toThrow("Ask the user for the link.");
    await expect(
      limitedReadUrl(allowed).run({ url: "not a url" }),
    ).rejects.toThrow("Read only links the user wrote");
    expect(undiciFetch).not.toHaveBeenCalled();
  });

  it("reads a link added to the set after it was made", async () => {
    undiciFetch.mockImplementation(async () => new Response("Later"));
    const links = new Set<string>();
    const read = limitedReadUrl(links);

    links.add(sameLink("https://example.com/later")!);

    expect(await read.run({ url: "https://example.com/later" })).toMatch(
      /\n\nLater$/,
    );
  });

  it("tells the model which links it reads, and to say when a page was fetched", () => {
    expect(limitedReadUrl(allowed).description).toContain(
      "must say when it was fetched",
    );
    expect(limitedReadUrl(allowed).description).toContain(
      "only links the user wrote in this conversation or that web_search found",
    );
  });
});

describe("limitLinks", () => {
  it("limits read_url and lets web_search add what it finds", async () => {
    undiciFetch.mockImplementation(async () => new Response("Found"));
    const found = JSON.stringify([{ url: "https://found.example/a" }]);
    const search = tool({
      name: "web_search",
      level: "public",
      description: "Searches.",
      input: z.object({}),
      run: async () => found,
    });
    const allowed = new Set<string>();
    const [limited, searching, other] = limitLinks(
      [readUrl, search, calculator],
      allowed,
    );

    await expect(
      limited.run({ url: "https://found.example/a" }),
    ).rejects.toThrow("Ask the user for the link.");
    expect(await searching.run({})).toBe(found);
    expect(await limited.run({ url: "https://found.example/a" })).toMatch(
      /\n\nFound$/,
    );
    expect(other).toBe(calculator);
  });

  it("keeps the reader's copies", async () => {
    await asOwner("truncate page_copies");
    undiciFetch.mockImplementation(async () => new Response("Kept"));
    const saved: Promise<void>[] = [];
    const reader = {
      person: "ana@example.com",
      keepAlive: (work: Promise<void>) => void saved.push(work),
    };
    const read = limitLinks(
      readingTools({ reader, embedder: undefined }),
      new Set(["https://example.com/a"]),
    ).find(({ name }) => name === "read_url")!;

    await read.run({ url: "https://example.com/a" });
    await Promise.all(saved);
    await read.run({ url: "https://example.com/a" });
    await Promise.all(saved);

    expect(undiciFetch).toHaveBeenCalledTimes(1);
  });
});
