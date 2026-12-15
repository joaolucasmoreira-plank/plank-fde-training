// What a tool is: a name, a description that tells the model when to call it,
// an input schema and a function that runs it, plus the code that runs one
// for a model. `tool()` makes `run` parse its input with the schema, so every
// caller (the tool loop, the AI SDK, the Agent SDK, a test) gets typed, valid
// input with the schema's defaults filled in. A tool that fails throws, and
// runTool hands the error to the model. The concrete tools live in tools.ts
// and knowledge-tools.ts. Node runs this file outside Next.js, so it imports
// packages only.

import { z } from "zod";

/** A tool's input: always an object, as the Anthropic API requires. */
export type ToolInput = z.ZodObject;

export type Tool<Input extends ToolInput = ToolInput> = {
  /** What the model calls it: letters, digits, _ and -, up to 64. */
  name: string;
  /** When to call it, not only what it does: the model chooses from this. */
  description: string;
  input: Input;
  // A method, so a list of tools can hold tools with different inputs.
  run(input: z.input<Input>, context?: ToolContext): Promise<string>;
};

/** What a tool gets besides its input. */
export type ToolContext = {
  /**
   * Fires when the caller no longer wants the result, such as when an agent
   * run's time is up or a chat reply is cancelled: stop the work then.
   */
  signal?: AbortSignal;
};

/** A tool as it's written: `run` gets the input the schema parsed. */
export type ToolDefinition<Input extends ToolInput> = Omit<
  Tool<Input>,
  "run"
> & {
  run(input: z.output<Input>, context?: ToolContext): Promise<string>;
};

const toolName = /^[a-zA-Z0-9_-]{1,64}$/;

/**
 * Defines a tool, typing `run`'s input from the schema. The tool's `run`
 * parses its input first, so a schema's defaults apply to every caller, and
 * input the schema rejects throws before the tool does anything.
 */
export function tool<Input extends ToolInput>(
  definition: ToolDefinition<Input>,
): Tool<Input> {
  if (!toolName.test(definition.name)) {
    throw new Error(
      `Invalid tool name "${definition.name}". Use letters, digits, _ and -, up to 64.`,
    );
  }
  return {
    ...definition,
    run: async (input, context) => {
      const parsed = definition.input.safeParse(input);
      if (!parsed.success) {
        throw new Error(`Invalid input:\n${z.prettifyError(parsed.error)}`);
      }
      return definition.run(parsed.data, context);
    },
  };
}

/** A tool call a model made, once it has run: what the model sees comes from result and failed. */
export type ToolCall = {
  name: string;
  /** The input as the model sent it, before the schema checked it. */
  input: unknown;
  /** The tool's answer, or what went wrong. */
  result: string;
  failed: boolean;
};

/** A tool's input schema as JSON Schema, the format both model APIs take. */
export function toolSchema(tool: Tool): {
  type: "object";
  [key: string]: unknown;
} {
  // The schema the model writes: a field with a default is optional to it.
  // The $schema key names the draft: the APIs don't need it.
  const schema: Record<string, unknown> = z.toJSONSchema(tool.input, {
    io: "input",
  });
  delete schema.$schema;
  return { ...schema, type: "object" };
}

/**
 * Runs the tool the model asked for, by name. Never throws: an unknown tool,
 * invalid input or a tool that fails comes back as a failed call, so the
 * model sees what went wrong.
 */
export async function runTool(
  tools: readonly Tool[],
  name: string,
  input: unknown,
  context: ToolContext = {},
): Promise<ToolCall> {
  const failed = (result: string): ToolCall => ({
    name,
    input,
    result,
    failed: true,
  });

  const found = tools.find((tool) => tool.name === name);
  if (found === undefined) {
    const names = tools.map((tool) => tool.name).join(", ") || "none";
    return failed(`No tool named "${name}". The tools are: ${names}.`);
  }

  try {
    return {
      name,
      input,
      // run parses the input itself.
      result: await found.run(input as never, context),
      failed: false,
    };
  } catch (error) {
    return failed(error instanceof Error ? error.message : String(error));
  }
}
