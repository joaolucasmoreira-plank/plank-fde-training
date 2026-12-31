// What a tool is: a name, the lowest access level that may call it, a
// description that tells the model when to call it, an input schema and a
// function that runs it, plus the code that runs one for a model. `tool()`
// makes `run` check the caller's level and parse its input with the schema, so
// every caller (the tool loop, the AI SDK, the Agent SDK, a test) is checked,
// and gets typed, valid input with the schema's defaults filled in. A tool that fails throws, and
// runTool hands the error to the model. The concrete tools live in tools.ts
// and knowledge-tools.ts. Node runs this file outside Next.js, so it imports
// by relative path.

import { z } from "zod";

import { atLeast, type Level } from "./levels.ts";

/** Who a tool is for: a level and the ones above it, or anyone. */
export type ToolLevel = "public" | Level;

/** Whether a caller may use what needs `needed`. A caller with no level is public. */
export function reaches(
  level: ToolLevel | undefined,
  needed: ToolLevel,
): boolean {
  if (needed === "public") return true;
  return level !== undefined && level !== "public" && atLeast(level, needed);
}

/** A tool's input: always an object, as the Anthropic API requires. */
export type ToolInput = z.ZodObject;

export type Tool<Input extends ToolInput = ToolInput> = {
  /** What the model calls it: letters, digits, _ and -, up to 64. */
  name: string;
  /** The lowest level that may call it. */
  level: ToolLevel;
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
  /** The level of whoever the call is for. Public when left out. */
  level?: ToolLevel;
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
 * first checks the caller's level, then parses its input, so a schema's
 * defaults apply to every caller, and a caller below the level or input the
 * schema rejects throws before the tool does anything.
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
      if (!reaches(context?.level, definition.level)) {
        throw new Error(
          `${definition.name} needs the ${definition.level} access level, and this person doesn't have it. Nothing was done. Don't try again: say they can't do this here.`,
        );
      }
      const parsed = definition.input.safeParse(input);
      if (!parsed.success) {
        throw new Error(`Invalid input:\n${z.prettifyError(parsed.error)}`);
      }
      return definition.run(parsed.data, context);
    },
  };
}

/** The tools a caller may use: what to offer the model. Each checks again when it's called. */
export const toolsFor = (
  level: ToolLevel | undefined,
  tools: readonly Tool[],
): Tool[] => tools.filter((tool) => reaches(level, tool.level));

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
