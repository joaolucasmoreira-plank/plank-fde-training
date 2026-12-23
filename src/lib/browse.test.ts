import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it } from "vitest";

import {
  Action,
  browse,
  browseInstructions,
  browsePrompt,
  describeStep,
  maxMaxSteps,
  serveLocalFile,
  untilAborted,
  type BrowseStep,
} from "./browse";
import { OutOfBoundsError, viewport, type Browser } from "./browser-agent";

const start = "http://127.0.0.1:4000/portal.html";
const goal = "Find the payment status of invoice INV-4411.";

/** A browser that records what it's asked and fails gotos it's told to. */
function fakeBrowser(options: { at?: string; refuse?: string[] } = {}) {
  const calls: string[] = [];
  let address = options.at ?? "about:blank";
  const browser: Browser = {
    async goto(url) {
      calls.push(`goto ${url}`);
      if (options.refuse?.includes(url)) {
        throw new OutOfBoundsError(
          url,
          "not the start site or a public address",
        );
      }
      address = url;
    },
    async screenshot() {
      calls.push("screenshot");
      return Buffer.from("png");
    },
    async click(x, y) {
      calls.push(`click ${x},${y}`);
    },
    async type(text) {
      calls.push(`type ${text}`);
    },
    async press(key) {
      calls.push(`press ${key}`);
    },
    async scroll(dx, dy) {
      calls.push(`scroll ${dx},${dy}`);
    },
    async wait(ms) {
      calls.push(`wait ${ms}`);
    },
    url: () => address,
    async close() {
      calls.push("close");
    },
  };
  return {
    browser,
    calls,
    actions: () => calls.filter((c) => c !== "screenshot"),
  };
}

/** A model that answers each step with the next of `answers`, as JSON text. */
function scriptedModel(answers: (Action | string)[]) {
  let next = 0;
  return new MockLanguageModelV4({
    doGenerate: async () => {
      const answer = answers[Math.min(next++, answers.length - 1)];
      return {
        content: [
          {
            type: "text",
            text:
              typeof answer === "string"
                ? answer
                : JSON.stringify({ action: answer }),
          },
        ],
        finishReason: { unified: "stop", raw: undefined },
        usage: {
          inputTokens: {
            total: 1_500,
            noCache: 1_500,
            cacheRead: undefined,
            cacheWrite: undefined,
          },
          outputTokens: { total: 40, text: 40, reasoning: undefined },
        },
        warnings: [],
      };
    },
  });
}

type Call = MockLanguageModelV4["doGenerateCalls"][number];

/** The text the model was given in one call. */
function textOf(call: Call): string {
  const user = call.prompt.findLast((message) => message.role === "user");
  if (user === undefined || typeof user.content === "string") return "";
  return user.content
    .map((part) => (part.type === "text" ? part.text : ""))
    .join("");
}

/** The images the model was given in one call. */
function imagesOf(call: Call) {
  return call.prompt.flatMap((message) =>
    message.role === "user" && typeof message.content !== "string"
      ? message.content.filter((part) => part.type === "file")
      : [],
  );
}

const portalRun: Action[] = [
  { action: "click", x: 280, y: 149, why: "focus invoice number field" },
  { action: "type", text: "INV-4411", why: "enter invoice number" },
  { action: "click", x: 417, y: 149, why: "press Look up" },
  {
    action: "done",
    result: "Paid on 2026-09-10 by ACH, reference FS-88213.",
    why: "the status shows on the page",
  },
];

describe("Action", () => {
  it.each([
    { action: "click", x: 1, y: 2, why: "w" },
    { action: "type", text: "INV-4411", why: "w" },
    { action: "press", key: "Enter", why: "w" },
    { action: "press", key: "Escape", why: "w" },
    { action: "press", key: "Tab", why: "w" },
    { action: "scroll", dx: 0, dy: 400, why: "w" },
    { action: "wait", ms: 1_000, why: "w" },
    { action: "goto", url: "https://example.com", why: "w" },
    { action: "done", result: "Paid.", why: "w" },
    { action: "give_up", reason: "No such invoice.", why: "w" },
  ])("takes $action", (shape) => {
    expect(Action.parse(shape)).toEqual(shape);
  });

  it.each([
    { action: "click", x: 1, y: 2 },
    { action: "click", x: "1", y: 2, why: "w" },
    { action: "press", key: "F5", why: "w" },
    { action: "drag", x: 1, y: 2, why: "w" },
    { action: "done", why: "w" },
    { action: "give_up", why: "w" },
    { action: "type", why: "w" },
  ])("refuses %o", (shape) => {
    expect(Action.safeParse(shape).success).toBe(false);
  });

  it("refuses done with an empty result and give_up with an empty reason", () => {
    expect(
      Action.safeParse({ action: "done", result: "", why: "w" }).success,
    ).toBe(false);
    expect(
      Action.safeParse({ action: "give_up", reason: "", why: "w" }).success,
    ).toBe(false);
  });
});

describe("browsePrompt", () => {
  it("gives the task, the address, the step and each action with its reason", () => {
    const steps: BrowseStep[] = [
      {
        number: 1,
        action: portalRun[0],
        model: "m",
        inputTokens: 0,
        outputTokens: 0,
      },
      {
        number: 2,
        action: { action: "goto", url: "https://x.test", why: "try x" },
        error: "page did not load: refused",
        model: "m",
        inputTokens: 0,
        outputTokens: 0,
      },
    ];
    const prompt = browsePrompt(goal, start, steps, 10);

    expect(prompt).toContain(`Task: ${goal}`);
    expect(prompt).toContain(`Address: ${start}`);
    expect(prompt).toContain("Step 3 of 10.");
    expect(prompt).toContain("1. click 280,149: focus invoice number field");
    expect(prompt).toContain(
      "2. goto https://x.test: try x (page did not load: refused)",
    );
  });

  it("states the fixed screen size in the instructions", () => {
    expect(browseInstructions).toContain(
      `${viewport.width} by ${viewport.height} pixels`,
    );
  });
});

describe("describeStep", () => {
  it.each<[Action, string]>([
    [portalRun[0], "1. click 280,149: focus invoice number field"],
    [portalRun[1], '1. type "INV-4411": enter invoice number'],
    [
      { action: "press", key: "Enter", why: "submit" },
      "1. press Enter: submit",
    ],
    [
      { action: "scroll", dx: 0, dy: 300, why: "see more" },
      "1. scroll 0,300: see more",
    ],
    [
      { action: "wait", ms: 500, why: "let it load" },
      "1. wait 500 ms: let it load",
    ],
    [portalRun[3], "1. done: the status shows on the page"],
    [
      { action: "give_up", reason: "No such invoice.", why: "nothing found" },
      "1. give_up: nothing found",
    ],
  ])("prints %o", (action, line) => {
    expect(
      describeStep({
        number: 1,
        action,
        model: "m",
        inputTokens: 0,
        outputTokens: 0,
      }),
    ).toBe(line);
  });

  it("rounds a click to whole pixels", () => {
    const action: Action = { action: "click", x: 280.4, y: 149.6, why: "w" };
    expect(
      describeStep({
        number: 2,
        action,
        model: "m",
        inputTokens: 0,
        outputTokens: 0,
      }),
    ).toBe("2. click 280,150: w");
  });
});

describe("browse", () => {
  it("runs 4 steps to done, giving the browser each action in order", async () => {
    const { browser, actions } = fakeBrowser({ at: start });
    const model = scriptedModel(portalRun);
    const seen: string[] = [];

    const result = await browse(goal, start, model, browser, {
      on: { step: (step) => seen.push(describeStep(step)) },
    });

    expect(result.outcome).toBe("done");
    expect(result.result).toBe(
      "Paid on 2026-09-10 by ACH, reference FS-88213.",
    );
    expect(result.steps).toHaveLength(4);
    expect(result.calls).toBe(4);
    expect(result.inputTokens).toBe(6_000);
    expect(result.outputTokens).toBe(160);
    expect(actions()).toEqual([
      "click 280,149",
      "wait 500",
      "type INV-4411",
      "click 417,149",
      "wait 500",
    ]);
    expect(seen).toEqual([
      "1. click 280,149: focus invoice number field",
      '2. type "INV-4411": enter invoice number',
      "3. click 417,149: press Look up",
      "4. done: the status shows on the page",
    ]);
  });

  it("asks for an answer as anyOf, without oneOf", async () => {
    const model = scriptedModel(portalRun);

    await browse("Find the invoice", start, model, fakeBrowser().browser);

    const schema = JSON.stringify(model.doGenerateCalls[0].responseFormat);
    expect(schema).toContain('"anyOf"');
    expect(schema).not.toContain('"oneOf"');
  });

  it("sends one screenshot a step, with the history so far", async () => {
    const { browser } = fakeBrowser({ at: start });
    const model = scriptedModel(portalRun);

    await browse(goal, start, model, browser);

    const calls = model.doGenerateCalls;
    expect(calls.map((call) => imagesOf(call).length)).toEqual([1, 1, 1, 1]);
    expect(imagesOf(calls[0])[0]).toMatchObject({ mediaType: "image/png" });
    expect(textOf(calls[0])).toContain("No actions yet.");
    expect(textOf(calls[3])).toContain("3. click 417,149: press Look up");
    expect(calls[0].prompt[0]).toMatchObject({ role: "system" });
  });

  it("goes to the start only when the browser has no page yet", async () => {
    const away = fakeBrowser();
    await browse(goal, start, scriptedModel([portalRun[3]]), away.browser);
    expect(away.calls[0]).toBe(`goto ${start}`);

    const there = fakeBrowser({ at: start });
    await browse(goal, start, scriptedModel([portalRun[3]]), there.browser);
    expect(there.calls).not.toContain(`goto ${start}`);
  });

  it("ends on give_up with its reason", async () => {
    const { browser, actions } = fakeBrowser({ at: start });
    const model = scriptedModel([
      portalRun[0],
      {
        action: "give_up",
        reason: "The portal has no such invoice.",
        why: "w",
      },
    ]);

    const result = await browse(goal, start, model, browser);

    expect(result.outcome).toBe("gave_up");
    expect(result.result).toBe("The portal has no such invoice.");
    expect(result.steps).toHaveLength(2);
    expect(actions()).toEqual(["click 280,149", "wait 500"]);
  });

  it("reports each call's tokens before its action, even when the run throws later", async () => {
    const { browser } = fakeBrowser();
    let shots = 0;
    browser.screenshot = async () => {
      if (++shots > 2) throw new Error("crashed");
      return Buffer.from("png");
    };
    const spent: object[] = [];

    await expect(
      browse(
        goal,
        start,
        scriptedModel(["not an action", portalRun[0]]),
        browser,
        {
          on: { spend: (used) => spent.push(used) },
        },
      ),
    ).rejects.toThrow("crashed");

    const used = {
      model: "mock-model-id",
      inputTokens: 1_500,
      outputTokens: 40,
    };
    expect(spent).toEqual([used, used]);
  });

  it("stops at the step limit, calling the model once a step", async () => {
    const { browser } = fakeBrowser({ at: start });
    const model = scriptedModel([portalRun[0]]);

    const result = await browse(goal, start, model, browser, { maxSteps: 3 });

    expect(result.outcome).toBe("stopped");
    expect(result.result).toBe("Stopped after 3 steps");
    expect(result.steps).toHaveLength(3);
    expect(model.doGenerateCalls).toHaveLength(3);
  });

  it("stops after 10 steps by default", async () => {
    const { browser } = fakeBrowser({ at: start });
    const model = scriptedModel([portalRun[0]]);

    const result = await browse(goal, start, model, browser);

    expect(result.result).toBe("Stopped after 10 steps");
    expect(model.doGenerateCalls).toHaveLength(10);
  });

  it.each([0, maxMaxSteps + 1, 2.5])("refuses %s steps", async (maxSteps) => {
    const { browser } = fakeBrowser({ at: start });
    await expect(
      browse(goal, start, scriptedModel(portalRun), browser, { maxSteps }),
    ).rejects.toThrow(`maxSteps must be from 1 to ${maxMaxSteps}`);
  });

  it("writes a goto that fails into the history as page did not load", async () => {
    const { browser } = fakeBrowser({
      at: start,
      refuse: ["http://10.0.0.5/admin"],
    });
    const model = scriptedModel([
      { action: "goto", url: "http://10.0.0.5/admin", why: "open admin" },
      { action: "give_up", reason: "Admin is out of reach.", why: "w" },
    ]);

    const result = await browse(goal, start, model, browser);

    expect(result.steps[0].error).toMatch(/^page did not load: /);
    expect(textOf(model.doGenerateCalls[1])).toContain(
      "1. goto http://10.0.0.5/admin: open admin (page did not load: ",
    );
    expect(result.outcome).toBe("gave_up");
  });

  it("tells the model when the start page didn't load", async () => {
    const { browser } = fakeBrowser({ refuse: [start] });
    const model = scriptedModel([portalRun[3]]);

    await browse(goal, start, model, browser);

    expect(textOf(model.doGenerateCalls[0])).toContain(
      "The start page did not load: page did not load: ",
    );
  });

  it("records another action that fails and goes on", async () => {
    const { browser } = fakeBrowser({ at: start });
    browser.wait = async () => {
      throw new Error("wait takes 0 to 30000 milliseconds");
    };
    const model = scriptedModel([
      { action: "wait", ms: 99_000, why: "let it load" },
      portalRun[3],
    ]);

    const result = await browse(goal, start, model, browser);

    expect(result.steps[0].error).toBe(
      "failed: wait takes 0 to 30000 milliseconds",
    );
    expect(textOf(model.doGenerateCalls[1])).toContain(
      "1. wait 99000 ms: let it load (failed: wait takes 0 to 30000 milliseconds)",
    );
    expect(result.outcome).toBe("done");
  });

  it("records an answer that isn't an action as a step, and goes on", async () => {
    const { browser, actions } = fakeBrowser({ at: start });
    const model = scriptedModel([
      '{"action":{"action":"drag","why":"w"}}',
      portalRun[3],
    ]);

    const result = await browse(goal, start, model, browser);

    expect(result.steps[0].action).toBeUndefined();
    expect(textOf(model.doGenerateCalls[1])).toContain(
      "1. no action: the answer wasn't a valid action",
    );
    expect(result.outcome).toBe("done");
    expect(result.inputTokens).toBe(3_000);
    expect(actions()).toEqual([]);
  });

  it("waits settleMs after a click or key press, and not after typing", async () => {
    const { browser, actions } = fakeBrowser({ at: start });
    const model = scriptedModel([
      { action: "press", key: "Enter", why: "w" },
      { action: "type", text: "x", why: "w" },
      portalRun[3],
    ]);

    await browse(goal, start, model, browser, { settleMs: 200 });

    expect(actions()).toEqual(["press Enter", "wait 200", "type x"]);
  });

  it("doesn't load the start again when it redirected elsewhere", async () => {
    const { browser, calls } = fakeBrowser({
      at: "http://127.0.0.1:4000/login?next=portal",
    });

    await browse(goal, start, scriptedModel([portalRun[3]]), browser);

    expect(calls.filter((call) => call.startsWith("goto"))).toEqual([]);
  });

  it("records an empty answer as a step, keeping its tokens, and goes on", async () => {
    const { browser } = fakeBrowser({ at: start });
    const answers = scriptedModel([portalRun[3]]);
    let call = 0;
    const model = new MockLanguageModelV4({
      doGenerate: async (options) => {
        const answer = await answers.doGenerate(options);
        // The first answer is empty and filtered, as a refusal can be.
        return call++ === 0
          ? {
              ...answer,
              content: [],
              finishReason: { unified: "content-filter", raw: undefined },
            }
          : answer;
      },
    });

    const result = await browse(goal, start, model, browser);

    expect(result.steps[0]).toMatchObject({
      action: undefined,
      error: "the model gave no answer",
      inputTokens: 1_500,
      outputTokens: 40,
    });
    expect(result.outcome).toBe("done");
    expect(result.inputTokens).toBe(3_000);
  });

  it("records a step whose answer takes too long, and goes on", async () => {
    const { browser } = fakeBrowser({ at: start });
    const answers = scriptedModel([portalRun[3]]);
    let call = 0;
    const model = new MockLanguageModelV4({
      doGenerate: async (options) => {
        if (call++ === 0) {
          // Hang until the step's timeout aborts the request.
          await new Promise((_, reject) =>
            options.abortSignal?.addEventListener("abort", () =>
              reject(options.abortSignal?.reason),
            ),
          );
        }
        return answers.doGenerate(options);
      },
    });

    const result = await browse(goal, start, model, browser, {
      stepTimeoutMs: 20,
    });

    expect(result.steps[0]).toMatchObject({
      action: undefined,
      error: "the model didn't answer within 0.02 seconds",
    });
    expect(describeStep(result.steps[0])).toBe(
      "1. no action: the model didn't answer within 0.02 seconds",
    );
    expect(result.outcome).toBe("done");
  });

  it("throws what the model's API throws", async () => {
    const { browser } = fakeBrowser({ at: start });
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        throw new Error("overloaded");
      },
    });

    await expect(browse(goal, start, model, browser)).rejects.toThrow(
      "overloaded",
    );
  });

  it("stops when its signal aborts", async () => {
    const { browser } = fakeBrowser({ at: start });
    const controller = new AbortController();
    controller.abort();

    await expect(
      browse(goal, start, scriptedModel(portalRun), browser, {
        signal: controller.signal,
      }),
    ).rejects.toThrow();
  });

  it("stops a browser call that never ends when its signal aborts", async () => {
    const { browser } = fakeBrowser({ at: start });
    browser.screenshot = () => new Promise(() => {});
    const controller = new AbortController();
    setTimeout(() => controller.abort(new Error("deadline")), 20);

    await expect(
      browse(goal, start, scriptedModel(portalRun), browser, {
        signal: controller.signal,
      }),
    ).rejects.toThrow("deadline");
  });
});

describe("untilAborted", () => {
  it("gives the work's value, or its signal's reason once aborted", async () => {
    await expect(untilAborted(Promise.resolve(1), undefined)).resolves.toBe(1);
    await expect(
      untilAborted(Promise.resolve(2), new AbortController().signal),
    ).resolves.toBe(2);
    await expect(
      untilAborted(
        Promise.reject(new Error("no")),
        new AbortController().signal,
      ),
    ).rejects.toThrow("no");
    await expect(
      untilAborted(new Promise(() => {}), AbortSignal.abort(new Error("gone"))),
    ).rejects.toThrow("gone");
  });
});

describe("serveLocalFile", () => {
  it("serves its one file over http and 404s everything else", async () => {
    const path = join(tmpdir(), `browse-test-${process.pid}.html`);
    await writeFile(path, "<h1>Portal</h1>");
    const local = await serveLocalFile(path);
    try {
      expect(local.url).toMatch(
        /^http:\/\/127\.0\.0\.1:\d+\/browse-test-\d+\.html$/,
      );
      const page = await fetch(local.url);
      expect(page.status).toBe(200);
      expect(page.headers.get("content-type")).toContain("text/html");
      expect(await page.text()).toBe("<h1>Portal</h1>");

      const origin = new URL(local.url).origin;
      for (const other of ["/", "/etc/passwd", "/../browse-test.html", "/x"]) {
        expect((await fetch(`${origin}${other}`)).status).toBe(404);
      }
      expect((await fetch(local.url, { method: "POST" })).status).toBe(405);
    } finally {
      await local.close();
    }
  });
});
