import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { runTool, tool, toolSchema } from "./tool";
import { calculator } from "./tools";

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

  it("parses run's input, so the schema's defaults apply to any caller", async () => {
    const run = vi.fn(async ({ path }: { path: string }) => `ls ${path}`);
    const ls = tool({
      name: "ls",
      description: "Lists a path.",
      input: z.object({ path: z.string().trim().default("") }),
      run,
    });

    expect(await ls.run({})).toBe("ls ");
    expect(await ls.run({ path: "  faq " })).toBe("ls faq");
    expect(run).toHaveBeenNthCalledWith(1, { path: "" }, undefined);
  });

  it("throws on input the schema refuses, before the tool runs", async () => {
    const run = vi.fn(async () => "ran");
    const echo = tool({
      name: "echo",
      description: "Echoes the text.",
      input: z.object({ text: z.string() }),
      run,
    });

    // @ts-expect-error: text must be a string.
    await expect(echo.run({ text: 2 })).rejects.toThrow(
      "Invalid input:\n✖ Invalid input: expected string, received number\n  → at text",
    );
    expect(run).not.toHaveBeenCalled();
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
    });
  });

  it("leaves a field with a default out of required, as the model may omit it", () => {
    const ls = tool({
      name: "ls",
      description: "Lists a path.",
      input: z.object({ path: z.string().default("") }),
      run: async () => "",
    });
    expect(toolSchema(ls)).toEqual({
      type: "object",
      properties: { path: { type: "string", default: "" } },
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
    const run = vi.fn(async () => "ran");
    const echo = tool({
      name: "echo",
      description: "Echoes the text.",
      input: z.object({ text: z.string() }),
      run,
    });

    const call = await runTool([echo], "echo", { text: 2 });

    expect(call).toMatchObject({ failed: true, input: { text: 2 } });
    expect(call.result).toBe(
      "Invalid input:\n✖ Invalid input: expected string, received number\n  → at text",
    );
    expect(run).not.toHaveBeenCalled();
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
