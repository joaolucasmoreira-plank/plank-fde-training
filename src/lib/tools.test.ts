import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { query } from "./db";
import {
  calculator,
  limitedReadUrl,
  linksIn,
  maxLinkLength,
  readUrl,
  registeredTools,
  runTool,
  sameLink,
  saveNoteTool,
  tool,
  toolSchema,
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

describe("tool", () => {
  it("types run's input from the schema", () => {
    const echo = tool({
      name: "echo",
      description: "Echoes the text.",
      input: z.object({ text: z.string() }),
      run: async ({ text }) => text,
    });
    expect(echo.name).toBe("echo");

    // These are checked by `pnpm typecheck`, not when the test runs.
    tool({
      name: "wrong_field",
      description: "Reads a field the schema doesn't have.",
      input: z.object({ text: z.string() }),
      // @ts-expect-error: the input has no `missing` field.
      run: async ({ missing }) => String(missing),
    });
    tool({
      name: "wrong_type",
      description: "Treats a string as a number.",
      input: z.object({ text: z.string() }),
      // @ts-expect-error: `text` is a string, not a number.
      run: async ({ text }: { text: number }) => String(text),
    });
    tool({
      name: "not_an_object",
      description: "Takes a bare string.",
      // @ts-expect-error: a tool's input must be an object schema.
      input: z.string(),
      run: async () => "",
    });
  });

  it.each(["", "has space", "a.b", "x".repeat(65)])(
    "refuses the name %j",
    (name) => {
      expect(() =>
        tool({
          name,
          description: "",
          input: z.object({}),
          run: async () => "",
        }),
      ).toThrow("Invalid tool name");
    },
  );
});

describe("registeredTools", () => {
  it("holds calculator, read_url and save_note without a Brave key", () => {
    expect(
      registeredTools({ braveSearchApiKey: null }).map(({ name }) => name),
    ).toEqual(["calculator", "read_url", "save_note"]);
  });

  it("adds web_search with a Brave key", () => {
    expect(
      registeredTools({ braveSearchApiKey: "BSA-test" }).map(
        ({ name }) => name,
      ),
    ).toEqual(["calculator", "read_url", "save_note", "web_search"]);
  });

  it("says when to call each tool", () => {
    for (const { description } of registeredTools({
      braveSearchApiKey: "BSA-test",
    })) {
      expect(description).toMatch(/Call it (for|when)/);
    }
    expect(calculator.description).toContain("Call it for any calculation");
  });
});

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

    expect(await readUrl.run({ url: "https://example.com/" })).toBe("Hi");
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

    expect(JSON.parse(await webSearch("BSA-test").run({ query: "q" }))).toEqual(
      [{ title: "T", url: "https://e.com", snippet: "S" }],
    );
  });

  it("save_note saves the note", async () => {
    await query("truncate notes");

    expect(await saveNoteTool.run({ content: "Remember this." })).toMatch(
      /^Saved the note \(id [0-9a-f-]{36}\)\.$/,
    );
    expect(await query("select content from notes")).toEqual([
      { content: "Remember this." },
    ]);
  });

  it("web_search passes its signal on to the search", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({}));
    vi.stubGlobal("fetch", fetch);
    const stop = new AbortController();

    await webSearch("BSA-test").run({ query: "q" }, { signal: stop.signal });
    stop.abort();

    expect(fetch.mock.calls[0][1]?.signal?.aborted).toBe(true);
  });

  it("save_note saves nothing once its signal has fired", async () => {
    await query("truncate notes");

    await expect(
      saveNoteTool.run(
        { content: "Too late." },
        { signal: AbortSignal.abort(new Error("Out of time.")) },
      ),
    ).rejects.toThrow("Out of time.");
    expect(await query("select content from notes")).toEqual([]);
  });

  it("schemas refuse input that doesn't fit", () => {
    expect(saveNoteTool.input.safeParse({ content: "" }).success).toBe(false);
    expect(calculator.input.safeParse({ expression: 2 }).success).toBe(false);
  });
});

describe("toolSchema", () => {
  it("turns the input into a JSON Schema object, without the $schema key", () => {
    expect(toolSchema(calculator)).toEqual({
      type: "object",
      properties: {
        expression: {
          type: "string",
          description: "The expression to work out.",
        },
      },
      required: ["expression"],
      additionalProperties: false,
    });
  });
});

describe("runTool", () => {
  const boom = tool({
    name: "boom",
    description: "Always fails.",
    input: z.object({}),
    async run() {
      throw new Error("It broke.");
    },
  });
  const tools = [calculator, boom];

  it("runs the tool with the parsed input and answers its result", async () => {
    expect(
      await runTool(tools, "calculator", { expression: "1234 * 5678" }),
    ).toEqual({
      name: "calculator",
      input: { expression: "1234 * 5678" },
      result: "7006652",
      failed: false,
    });
  });

  it("passes the caller's signal on to the tool", async () => {
    const run = vi.fn(async () => "ok");
    const signal = new AbortController().signal;

    await runTool(
      [tool({ name: "wait", description: "Waits.", input: z.object({}), run })],
      "wait",
      {},
      { signal },
    );

    expect(run).toHaveBeenCalledWith({}, { signal });
  });

  it("answers an unknown tool as a failure that names the tools", async () => {
    expect(await runTool(tools, "weather", {})).toEqual({
      name: "weather",
      input: {},
      result: 'No tool named "weather". The tools are: calculator, boom.',
      failed: true,
    });
    expect((await runTool([], "weather", {})).result).toBe(
      'No tool named "weather". The tools are: none.',
    );
  });

  it("answers input the schema refuses as a failure, without running the tool", async () => {
    const run = vi.spyOn(calculator, "run");

    const call = await runTool(tools, "calculator", { expression: 2 });

    expect(call).toMatchObject({ failed: true, input: { expression: 2 } });
    expect(call.result).toBe(
      "Invalid input:\n✖ Invalid input: expected string, received number\n  → at expression",
    );
    expect(run).not.toHaveBeenCalled();
    run.mockRestore();
  });

  it("answers what the tool throws as a failure, never throwing itself", async () => {
    expect(await runTool(tools, "boom", {})).toEqual({
      name: "boom",
      input: {},
      result: "It broke.",
      failed: true,
    });
    expect(
      (await runTool(tools, "calculator", { expression: "1/0" })).result,
    ).toBe("Division by zero.");
  });
});

describe("in plain Node, as pnpm chat runs", () => {
  it("loads the tools and saves a note", async () => {
    const script = `
      const { registeredTools } = await import("./src/lib/tools.ts");
      const save = registeredTools().find(({ name }) => name === "save_note");
      console.log(await save.run({ content: "From plain Node." }));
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
  }, 30_000);
});

describe("linksIn", () => {
  it("finds each link as written and without the punctuation after it", () => {
    expect(
      linksIn(
        "Read https://example.com/a, then (https://example.com/b) and https://example.com/c?x=1. Done!",
      ),
    ).toEqual([
      "https://example.com/a,",
      "https://example.com/a",
      "https://example.com/b)",
      "https://example.com/b",
      "https://example.com/c?x=1.",
      "https://example.com/c?x=1",
    ]);
  });

  it("keeps a link that ends in punctuation of its own", () => {
    expect(linksIn("<https://example.com/search?q=wow!>")).toEqual([
      "https://example.com/search?q=wow!",
      "https://example.com/search?q=wow",
    ]);
    expect(linksIn("https://example.com/a")).toEqual(["https://example.com/a"]);
  });

  it("keeps a bracket the link opened, and drops one the sentence did", () => {
    expect(
      linksIn(
        "Compare https://en.wikipedia.org/wiki/Foo_(bar) (or https://example.com/a?x[0]=1). 'https://example.com/q'",
      ),
    ).toEqual([
      "https://en.wikipedia.org/wiki/Foo_(bar)",
      "https://example.com/a?x[0]=1).",
      "https://example.com/a?x[0]=1",
      "https://example.com/q'",
      "https://example.com/q",
    ]);
  });

  it("ends a link at full-width punctuation", () => {
    expect(
      linksIn("https://example.com/a。次（https://example.com/b）"),
    ).toEqual(["https://example.com/a", "https://example.com/b"]);
  });

  it("leaves out a link longer than maxLinkLength", () => {
    expect(linksIn(`https://example.com/${"a".repeat(maxLinkLength)}`)).toEqual(
      [],
    );
  });

  it("trims a long run of punctuation quickly", () => {
    const started = performance.now();

    expect(linksIn(`https://a${".".repeat(2000)}`).at(-1)).toBe("https://a");
    expect(linksIn(`https://a${")".repeat(2000)}`).at(-1)).toBe("https://a");
    expect(performance.now() - started).toBeLessThan(100);
  });

  it("finds none in text without http or https links", () => {
    expect(linksIn("See example.com or ftp://example.com/file.")).toEqual([]);
  });
});

describe("sameLink", () => {
  it("ignores the host's case, the fragment and a bare host's slash", () => {
    const link = sameLink("https://example.com/policy");

    expect(sameLink("https://EXAMPLE.com/policy")).toBe(link);
    expect(sameLink("https://example.com/policy#refunds")).toBe(link);
    expect(sameLink("https://example.com")).toBe(
      sameLink("https://example.com/"),
    );
  });

  it("keeps the path as written, so /policy/ isn't /policy", () => {
    expect(sameLink("https://example.com/policy/")).not.toBe(
      sameLink("https://example.com/policy"),
    );
  });

  it("keeps the query, so a link with data added isn't the same", () => {
    expect(sameLink("https://example.com/policy?d=secret")).not.toBe(
      sameLink("https://example.com/policy"),
    );
  });

  it("is undefined for what isn't an http or https URL", () => {
    expect(sameLink("not a url")).toBeUndefined();
    expect(sameLink("file:///etc/passwd")).toBeUndefined();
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
    ).toBe("Hi");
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

    expect(await read.run({ url: "https://example.com/later" })).toBe("Later");
  });

  it("tells the model which links it reads", () => {
    expect(limitedReadUrl(allowed).description).toContain(
      "only links the user wrote in this conversation or that web_search found",
    );
  });
});
