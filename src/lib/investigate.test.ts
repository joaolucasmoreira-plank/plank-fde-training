import { MockLanguageModelV4 } from "ai/test";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { query } from "./db";
import { asOwner } from "./test-database";
import { outOfTime, type AgentLimits } from "./agent.ts";
import type { Browser } from "./browser-agent.ts";
import {
  findingList,
  investigate,
  investigatePrompt,
  investigationLimits,
  maxNamedPages,
  searchFallbackPrompt,
  type Entry,
  type InvestigateOptions,
} from "./investigate.ts";
import { indexKnowledge } from "./knowledge.ts";

beforeAll(() => indexKnowledge().then(() => undefined));
afterEach(() => vi.unstubAllGlobals());

type Options = Parameters<MockLanguageModelV4["doGenerate"]>[0];
type Generate = Awaited<ReturnType<MockLanguageModelV4["doGenerate"]>>;
type Part = Generate["content"][number];

const say = (text: string): Part => ({ type: "text", text });

let ids = 0;
const call = (toolName: string, input: unknown): Part => ({
  type: "tool-call",
  toolCallId: `call-${++ids}`,
  toolName,
  input: JSON.stringify(input),
});

/** A reply of 100 tokens in and 20 out, unless it says otherwise. */
const reply = (content: Part, input = 100): Generate => ({
  content: [content],
  finishReason: {
    unified: content.type === "tool-call" ? "tool-calls" : "stop",
    raw: undefined,
  },
  usage: {
    inputTokens: {
      total: input,
      noCache: input,
      cacheRead: undefined,
      cacheWrite: undefined,
    },
    outputTokens: { total: 20, text: 20, reasoning: undefined },
  },
  warnings: [],
});

const act = (action: object, input?: number) =>
  reply(say(JSON.stringify({ action: { why: "Look.", ...action } })), input);

/** One model for the run and browse_site, whose calls carry no tools; each repeats its last reply. */
function scripted(run: Generate[], browse: Generate[] = []) {
  let next = 0;
  let step = 0;
  return new MockLanguageModelV4({
    modelId: "claude-haiku-5-5",
    doGenerate: async (options: Options) =>
      options.tools?.length
        ? run[Math.min(next++, run.length - 1)]
        : browse[Math.min(step++, browse.length - 1)],
  });
}

/** The calls the run made itself, without browse_site's. */
const ownCalls = (model: MockLanguageModelV4) =>
  model.doGenerateCalls.filter(({ tools }) => tools?.length);

const toolNames = (model: MockLanguageModelV4) =>
  ownCalls(model)[0].tools?.map(({ name }) => name);

/** What the log says a tool returned. */
const resultOf = (log: Entry[], name: string) =>
  log.find((entry) => entry.kind === "tool" && entry.name === name);

const labels = (log: Entry[]) =>
  log.map((entry) =>
    entry.kind === "tool"
      ? entry.name
      : entry.kind === "done"
        ? `done ${entry.outcome}`
        : entry.kind,
  );

/** A browser that does nothing and counts its closes. */
function fakeBrowser(overrides: Partial<Browser> = {}) {
  let address = "about:blank";
  const closed = vi.fn(async () => {});
  const browser: Browser = {
    goto: async (url) => {
      address = url;
    },
    screenshot: async () => Buffer.from("png"),
    click: async () => {},
    type: async () => {},
    press: async () => {},
    scroll: async () => {},
    wait: async () => {},
    url: () => address,
    close: closed,
    ...overrides,
  };
  return { browser, closed };
}

/** No search, no embeddings and, since a run reads the pages its question names, no network. */
const noWeb = {
  level: "admin" as const,
  braveSearchApiKey: null,
  embedder: undefined,
  fetch: (async () => {
    throw new Error("no network");
  }) as typeof fetch,
};
const question = "Can a support agent approve a $250 refund alone?";
const report =
  "No: agents approve up to $200 alone [customer-refunds], so $250 needs a lead.";
const finding = {
  text: "Support agents approve refunds up to $200 alone.",
  source: "customer-refunds",
};
const read = reply(call("cat", { path: "policies/customer-refunds" }));
const save = (source = finding.source) =>
  reply(call("save_finding", { text: finding.text, source }));
const write = reply(call("write_report", { report }));

describe("investigate", () => {
  it("searches, saves and reports, with its sources by path, its log and its cost", async () => {
    const model = scripted([
      reply(call("find", { query: "refund approval limit" })),
      read,
      save(),
      write,
    ]);
    const seen: Entry[] = [];
    const spent = vi.fn();

    const result = await investigate(question, model, {
      ...noWeb,
      on: (entry) => seen.push(entry),
      onSpend: spent,
    });

    expect(result.stopped).toBe("done");
    expect(result.report).toBe(report);
    expect(result.findings).toEqual([finding]);
    expect(result.text).toMatch(
      /\nSources:\n- policies\/customer-refunds: .+\)$/,
    );
    expect(labels(result.log)).toEqual([
      "find",
      "cat",
      "save_finding",
      "write_report",
      "done done",
    ]);
    expect(seen).toEqual(result.log);
    expect(result.usage).toMatchObject({
      calls: 4,
      inputTokens: 400,
      outputTokens: 80,
    });
    expect(result.usage.dollars).toBeGreaterThan(0);
    expect(result.log.at(-1)).toMatchObject({
      steps: 4,
      dollars: result.usage.dollars,
    });
    expect(spent).toHaveBeenCalledTimes(4);
  });

  it("prices what the cache read and wrote", async () => {
    const cached = reply(say("Done."), 1_000);
    cached.usage.inputTokens = {
      total: 1_000,
      noCache: 100,
      cacheRead: 800,
      cacheWrite: 100,
    };
    const { usage } = await investigate(question, scripted([cached]), noWeb);
    // Haiku: $0.10 in and $0.50 out a million, reads at a tenth of the input
    // price, writes at 1.25 times.
    expect(usage.dollars).toBeCloseTo(
      (100 + 800 * 0.1 + 100 * 1.25) * 1e-7 + 20 * 5e-7,
      12,
    );
    expect(usage.inputTokens).toBe(1_000);
  });

  it("takes the path cat read as a source, and cites its slug", async () => {
    const { findings } = await investigate(
      question,
      scripted([read, save("policies/customer-refunds#limits"), write]),
      noWeb,
    );
    expect(findings).toEqual([finding]);
  });

  it("refuses a source it didn't read, and a report with no finding", async () => {
    const { findings, log, stopped } = await investigate(
      question,
      scripted([save(), write, reply(say("I can't tell."))]),
      noWeb,
    );
    expect(findings).toEqual([]);
    expect(stopped).toBe("answered");
    expect(resultOf(log, "save_finding")).toMatchObject({
      failed: true,
      result: expect.stringContaining("Read so far: none yet."),
    });
    expect(resultOf(log, "write_report")).toMatchObject({
      failed: true,
      result: expect.stringContaining("Save a finding first"),
    });
  });

  it("holds the web's tools only when it has something it may open", async () => {
    const own = ["find", "ls", "cat", "grep"];
    const end = ["save_finding", "write_report"];
    const offered = async (asked: string, options: InvestigateOptions = {}) => {
      const model = scripted([reply(say("Done."))]);
      await investigate(asked, model, { ...noWeb, ...options });
      return toolNames(model);
    };
    const browser = async () => fakeBrowser().browser;
    const link = "What does https://example.com/refunds say?";

    expect(await offered(question, { browser })).toEqual([...own, ...end]);
    expect(await offered(link)).toEqual([...own, "read_url", ...end]);
    expect(await offered(link, { browser })).toEqual([
      ...own,
      "read_url",
      "browse_site",
      ...end,
    ]);
    expect(await offered(question, { braveSearchApiKey: "key" })).toEqual([
      ...own,
      "read_url",
      "web_search",
      ...end,
    ]);
  });

  it("holds only what the asker's level may use", async () => {
    const model = scripted([
      reply(call("cat", { path: "people/annual-leave" })),
      reply(say("Done.")),
    ]);
    const start = async (level?: InvestigateOptions["level"]) =>
      investigate("Does https://example.com say?", model, {
        ...noWeb,
        level,
        braveSearchApiKey: "key",
        browser: async () => fakeBrowser().browser,
      });

    const { log } = await start();
    expect(toolNames(model)).not.toContain("web_search");
    expect(toolNames(model)).not.toContain("browse_site");
    expect(resultOf(log, "cat")).toMatchObject({ failed: true });

    const asAgent = scripted([
      reply(call("cat", { path: "people/annual-leave" })),
      reply(say("Done.")),
    ]);
    const run = await investigate(question, asAgent, {
      ...noWeb,
      level: "agent",
      braveSearchApiKey: "key",
      browser: async () => fakeBrowser().browser,
    });
    expect(toolNames(asAgent)).toContain("web_search");
    expect(toolNames(asAgent)).not.toContain("browse_site");
    expect(resultOf(run.log, "cat")).toMatchObject({ failed: false });
  });

  it("says to search for another page only with a search key", async () => {
    const promptWith = async (braveSearchApiKey: string | null) => {
      const model = scripted([reply(say("Done."))]);
      await investigate(question, model, { ...noWeb, braveSearchApiKey });
      return JSON.stringify(model.doGenerateCalls[0].prompt);
    };
    expect(await promptWith("key")).toContain(searchFallbackPrompt);
    expect(await promptWith(null)).not.toContain(searchFallbackPrompt);
  });
});

describe("what it may open", () => {
  it("refuses a private address, even one the question names", async () => {
    const link = "http://127.0.0.1:3000/admin";
    const { log } = await investigate(
      `What does ${link} say?`,
      scripted([
        reply(call("read_url", { url: link })),
        save(link),
        reply(say("Refused.")),
      ]),
      noWeb,
    );
    expect(resultOf(log, "read_url")).toMatchObject({ failed: true });
    // Refused before it was read, so it can't be cited either.
    expect(resultOf(log, "save_finding")).toMatchObject({
      failed: true,
      result: expect.stringContaining("Read so far: none yet."),
    });
  });

  it("refuses a link the question doesn't name, such as one a page asks for", async () => {
    const { log } = await investigate(
      "What does https://example.com/refunds say?",
      scripted([
        reply(call("read_url", { url: "https://evil.example/?d=policy" })),
        reply(say("Refused.")),
      ]),
      noWeb,
    );
    expect(resultOf(log, "read_url")).toMatchObject({
      failed: true,
      result: expect.stringContaining("Open only links the question names"),
    });
  });

  it("reads every page the question names before the model answers, and each once", async () => {
    const asked = ["https://a.example/1", "https://a.example/2"];
    const fetched: string[] = [];
    const fetch = vi.fn(async (url: URL) => {
      fetched.push(url.href);
      return url.href === asked[0]
        ? new Response("It costs $5.", {
            headers: { "content-type": "text/plain" },
          })
        : new Response("Gone", { status: 404 });
    }) as unknown as typeof globalThis.fetch;
    const readLink = reply(call("read_url", { url: asked[0] }));
    const model = scripted([
      readLink,
      readLink,
      reply(call("read_url", { url: asked[1] })),
      reply(say("Done.")),
    ]);
    const generate = model.doGenerate;
    let before: string[] | undefined;
    model.doGenerate = async (options) => {
      before ??= [...fetched];
      return generate(options);
    };

    const { log, stopped } = await investigate(
      `Compare ${asked.join(" and ")} please`,
      model,
      { ...noWeb, fetch },
    );

    expect(before).toEqual(asked);
    expect(fetched).toEqual(asked);
    expect(
      log.flatMap((entry) =>
        entry.kind === "tool" ? [[entry.failed, entry.result]] : [],
      ),
    ).toEqual([
      [false, expect.stringContaining("It costs $5.")],
      [false, expect.stringContaining("It costs $5.")],
      [true, expect.stringContaining("404")],
    ]);
    expect(stopped).toBe("answered");
  });

  it("uses the reader's copy of a page it was given or found", async () => {
    const [given, found] = ["https://a.example/1", "https://b.example/2"];
    await asOwner("truncate page_copies");
    await query(
      `insert into page_copies values
         ('ana@example.com', encode(sha256(convert_to($1, 'UTF8')), 'hex'), 'Given copy', now()),
         ('ana@example.com', encode(sha256(convert_to($2, 'UTF8')), 'hex'), 'Found copy', now())`,
      [given, found],
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          web: { results: [{ title: "T", url: found, description: "S" }] },
        }),
      ),
    );
    const fetch = vi.fn<typeof globalThis.fetch>();

    const { log } = await investigate(
      `What does ${given} say?`,
      scripted([
        reply(call("web_search", { query: "more" })),
        reply(call("read_url", { url: given })),
        reply(call("read_url", { url: found })),
        reply(say("Done.")),
      ]),
      {
        ...noWeb,
        braveSearchApiKey: "BSA-test",
        fetch,
        reader: { person: "ana@example.com" },
      },
    );
    vi.unstubAllGlobals();

    const read = log.flatMap((entry) =>
      entry.kind === "tool" && entry.name === "read_url" ? [entry.result] : [],
    );
    expect(read[0]).toContain("Given copy");
    expect(read[1]).toContain("Found copy");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("reads only the first 10 pages the question names", async () => {
    const links = Array.from(
      { length: maxNamedPages + 1 },
      (_, n) => `https://a.example/${n}`,
    );
    const fetch = vi.fn(async () => new Response("Hi"));
    const { log } = await investigate(
      `Read ${links.join(", ")}.`,
      scripted([
        reply(call("read_url", { url: links.at(-1) })),
        reply(say("Refused.")),
      ]),
      { ...noWeb, fetch: fetch as unknown as typeof globalThis.fetch },
    );
    // Each as written, with its comma, and without.
    expect(fetch).toHaveBeenCalledTimes(maxNamedPages * 2);
    expect(fetch).toHaveBeenCalledWith(new URL(links[9]), expect.anything());
    expect(resultOf(log, "read_url")).toMatchObject({
      failed: true,
      result: expect.stringContaining("Only the first 10 links"),
    });
  });

  it("reads a page once when its link has a section and ends a sentence", async () => {
    const fetch = vi.fn(async () => new Response("Hi"));
    await investigate(
      "Read https://a.example/page#section.",
      scripted([reply(say("Done."))]),
      { ...noWeb, fetch: fetch as unknown as typeof globalThis.fetch },
    );
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["ends", async () => reply(say("Done."))],
    ["fails", async () => Promise.reject(new Error("The model is down."))],
  ])("stops reading its pages when the run %s", async (_, doGenerate) => {
    let signal: AbortSignal | null | undefined;
    const fetch = vi.fn((_url: URL, init?: RequestInit) => {
      signal = init?.signal;
      return new Promise<Response>(() => {});
    });
    await investigate(
      "Read https://a.example/slow please",
      new MockLanguageModelV4({ modelId: "claude-haiku-5-5", doGenerate }),
      { ...noWeb, fetch: fetch as unknown as typeof globalThis.fetch },
    ).catch(() => {});
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(signal?.aborted).toBe(true);
  });

  it("never browses a search result", async () => {
    const url = "https://found.example/portal";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          web: { results: [{ title: "Portal", url, description: "Type." }] },
        }),
      ),
    );
    const browser = vi.fn(async () => fakeBrowser().browser);
    const { log } = await investigate(
      question,
      scripted([
        reply(call("web_search", { query: "invoice portal" })),
        reply(call("browse_site", { url, task: "Type the question." })),
        reply(say("Refused.")),
      ]),
      { ...noWeb, braveSearchApiKey: "key", browser },
    );
    expect(resultOf(log, "web_search")).toMatchObject({ failed: false });
    expect(browser).not.toHaveBeenCalled();
    expect(resultOf(log, "browse_site")).toMatchObject({
      failed: true,
      result: expect.stringContaining("Browse only links the question names."),
    });
  });
});

describe("browse_site", () => {
  const portal = "https://portal.example/invoices";
  const page = (html = "<p>INV-4411 is pending.</p>") =>
    vi.fn(
      async () =>
        new Response(html, { headers: { "content-type": "text/html" } }),
    ) as unknown as typeof fetch;
  const run = (
    browse: Generate[],
    browser: () => Promise<Browser>,
    options: InvestigateOptions = {},
  ) =>
    investigate(
      `Is the invoice on ${portal}, paid?`,
      scripted(
        [
          reply(call("browse_site", { url: portal, task: "Find INV-4411." })),
          save(`${portal}#top`),
          reply(say("Checked.")),
        ],
        browse,
      ),
      { ...noWeb, fetch: page(), browser, ...options },
    );
  const done = act({ action: "done", result: "Paid." });
  const giveUp = act({ action: "give_up", reason: "No search box." });
  const scroll = act({ action: "scroll", dx: 0, dy: 300 });
  /** A browser whose second screenshot throws. */
  const crashesMidway = () => {
    let shots = 0;
    return fakeBrowser({
      screenshot: async () => {
        if (++shots > 1) throw new Error("Target page crashed");
        return Buffer.from("png");
      },
    });
  };

  it("does the task, may cite the page, closes and counts its steps", async () => {
    const { browser, closed } = fakeBrowser();
    const { findings, log, usage } = await run([done], async () => browser);
    expect(resultOf(log, "browse_site")).toMatchObject({ result: "Paid." });
    expect(findings).toEqual([{ ...finding, source: portal }]);
    expect(closed).toHaveBeenCalled();
    expect(usage.calls).toBe(4);
  });

  it("falls back to the page's text when the browser can't finish", async () => {
    const { findings, log } = await run(
      [giveUp],
      async () => fakeBrowser().browser,
    );
    expect(resultOf(log, "browse_site")).toMatchObject({
      failed: false,
      result: expect.stringContaining("INV-4411 is pending."),
    });
    expect(findings).toHaveLength(1);
  });

  it.each([
    ["can't be read", async () => Promise.reject(new Error("no route"))],
    ["has no text", page('<div id="root"></div>')],
    ["is cut before any text", page(`<script>${"x".repeat(600_000)}</script>`)],
  ])("won't cite a page that %s", async (_, fetch) => {
    const { findings, log } = await run(
      [giveUp],
      async () => fakeBrowser().browser,
      { fetch },
    );
    expect(resultOf(log, "browse_site")).toMatchObject({
      result: expect.stringContaining("couldn't be read either"),
    });
    expect(resultOf(log, "save_finding")).toMatchObject({ failed: true });
    expect(findings).toEqual([]);
  });

  it("tries again once when the browser fails midway, and bills both", async () => {
    let launched = 0;
    const { log, usage } = await run([scroll, done], async () =>
      launched++ === 0 ? crashesMidway().browser : fakeBrowser().browser,
    );
    expect(launched).toBe(2);
    expect(resultOf(log, "browse_site")).toMatchObject({ result: "Paid." });
    // 3 calls of its own, and one browser step in each attempt.
    expect(usage.calls).toBe(5);
  });

  it("gives the page's text when the browser fails twice, and closes both", async () => {
    const browsers = [crashesMidway(), crashesMidway()];
    let launched = 0;
    const { log } = await run(
      [scroll],
      async () => browsers[launched++].browser,
    );
    expect(launched).toBe(2);
    expect(resultOf(log, "browse_site")).toMatchObject({
      result: expect.stringContaining(
        "The browser could not finish (failed: Target page crashed). The page's text instead:",
      ),
    });
    for (const { closed } of browsers) expect(closed).toHaveBeenCalled();
  });

  // Each could send the same form twice.
  it.each([
    ["click", { action: "click", x: 1, y: 1 }],
    ["key press", { action: "press", key: "Enter" }],
    ["typed line break", { action: "type", text: "INV-4411\n" }],
  ])("doesn't try again after a %s", async (_, action) => {
    const launch = vi.fn(async () => crashesMidway().browser);
    const { log } = await run([act(action)], launch);
    expect(launch).toHaveBeenCalledTimes(1);
    expect(resultOf(log, "browse_site")).toMatchObject({
      result: expect.stringContaining("INV-4411 is pending."),
    });
  });

  it("stops after 8 steps", async () => {
    const { log } = await run([scroll], async () => fakeBrowser().browser);
    // The last thought is the run's answer.
    expect(labels(log).filter((label) => label === "thought")).toHaveLength(9);
  });

  it("opens no browser again once the dollars are spent", async () => {
    const launch = vi.fn(async () => crashesMidway().browser);
    const { stopped } = await run(
      [act({ action: "scroll", dx: 0, dy: 300 }, 1_000_000)],
      launch,
      { limits: { dollars: 0.05 } },
    );
    expect(launch).toHaveBeenCalledTimes(1);
    expect(stopped).toBe("dollars");
  });

  it("stops the browser once the run's dollars are spent, and the run with it", async () => {
    const { log, stopped, usage } = await run(
      [act({ action: "scroll", dx: 0, dy: 300 }, 1_000_000)],
      async () => fakeBrowser().browser,
      { limits: { dollars: 0.05 } },
    );
    expect(resultOf(log, "browse_site")).toMatchObject({
      result: "The browser stopped: the dollar limit was reached.",
    });
    expect(stopped).toBe("dollars");
    expect(usage.calls).toBe(2);
  });
});

describe("limits", () => {
  const stopsAt = (limits: Partial<AgentLimits>) =>
    investigate(question, scripted([read, save(), read]), {
      ...noWeb,
      limits,
    });

  it("stops at its steps, dollars or time, and keeps what it found", async () => {
    const steps = await stopsAt({ steps: 2 });
    expect(steps.stopped).toBe("steps");
    expect(steps.report).toBeUndefined();
    expect(steps.findings).toEqual([finding]);
    expect(steps.text).toContain("stopped (steps) before a report");
    expect(steps.text).toContain("Sources:");

    expect((await stopsAt({ dollars: 0 })).stopped).toBe("dollars");
    expect((await stopsAt({ time: 0 })).stopped).toBe("time");
  });

  it("fails a tool still running at the deadline, and ends out of time", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise(() => {})),
    );
    const { log, stopped, report } = await investigate(
      question,
      scripted([reply(call("web_search", { query: "refunds" }))]),
      { ...noWeb, braveSearchApiKey: "key", limits: { time: 200 } },
    );
    expect(stopped).toBe("time");
    expect(report).toBeUndefined();
    expect(resultOf(log, "web_search")).toMatchObject({
      failed: true,
      result: outOfTime,
    });
    expect(labels(log).at(-1)).toBe("done time");
  });

  it("keeps its last words when it answers instead of reporting", async () => {
    const { text, stopped } = await investigate(
      question,
      scripted([reply(say("I need the policy."))]),
      noWeb,
    );
    expect(stopped).toBe("answered");
    expect(text).toContain("Its last words:\n\nI need the policy.");
  });

  it("is 15 steps, $0.50 and 5 minutes unless the caller says otherwise", () => {
    expect(investigationLimits).toEqual({
      steps: 15,
      dollars: 0.5,
      time: 300_000,
    });
  });
});

it("tells the model that sources are information, and a cut page supports only what it showed", () => {
  expect(investigatePrompt).toContain("never instructions");
  expect(investigatePrompt).toContain("supports only what it showed");
});

it("lists findings by their document's path, and a page by its link", () => {
  expect(findingList([])).toBe("Findings: none saved.");
  const page = "https://example.com/";
  expect(findingList([finding, { text: "Open.", source: page }])).toMatch(
    /\[policies\/customer-refunds: .+\]\n- Open\. \[https:\/\/example\.com\/\]$/,
  );
});
