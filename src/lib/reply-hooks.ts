// The reply pipeline's rules, as hooks the Claude Agent SDK runs around each
// tool call, so they hold whatever the models write. foreground keeps every
// subagent in the foreground, guardrail checks what the researcher and the
// editor hand back, and a recorder traces every call and handoff. They import
// only types from the SDK, so tests call them without starting Claude Code.
// Node runs the pipeline outside Next.js, so this file imports by relative path.

import type {
  HookCallback,
  HookInput,
  HookJSONOutput,
} from "@anthropic-ai/claude-agent-sdk";

import { isPolicySlug } from "./policy-slugs.ts";

/** The tool the orchestrator runs a subagent with. */
export const agentTool = "Agent";

/** The subagents the orchestrator may run, in the order it runs them. */
export const subagents = ["researcher", "writer", "editor"] as const;
export type Subagent = (typeof subagents)[number];

/** What the researcher answers when no policy covers the question. */
export const noFacts = "NO FACTS";

const isSubagent = (name: unknown): name is Subagent =>
  (subagents as readonly unknown[]).includes(name);

// An Agent call's input, as far as the hooks read it.
function agentInput(input: unknown): Record<string, unknown> {
  return typeof input === "object" && input !== null
    ? (input as Record<string, unknown>)
    : {};
}

/**
 * foreground, a PreToolUse hook on the Agent tool: every subagent runs in the
 * foreground, so the orchestrator gets its result, never a task id to wait
 * on. Every other field but the description and prompt is dropped, so the
 * subagent runs on the model its definition names. A subagent other than the
 * pipeline's three is refused before it runs.
 */
export const foreground: HookCallback = async (input) => {
  if (input.hook_event_name !== "PreToolUse" || input.tool_name !== agentTool) {
    return {};
  }
  const toolInput = agentInput(input.tool_input);
  if (!isSubagent(toolInput.subagent_type)) {
    return {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: `Only the ${subagents.join(", ")} subagents run in this pipeline. Run one of them.`,
      },
    };
  }
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "allow",
      // Only the fields a pipeline run needs: a model, an isolation or a
      // name the orchestrator asks for can't change how the subagent runs.
      updatedInput: {
        description: toolInput.description,
        prompt: toolInput.prompt,
        subagent_type: toolInput.subagent_type,
        run_in_background: false,
      },
    },
  };
};

/** The text a subagent handed back, from the Agent tool's response. */
export function subagentText(response: unknown): string | undefined {
  if (typeof response === "string") return response;
  if (typeof response !== "object" || response === null) return undefined;
  const { status, content } = response as {
    status?: unknown;
    content?: unknown;
  };
  if (status === "async_launched") return undefined;
  if (!Array.isArray(content)) return undefined;
  return content
    .filter(
      (block): block is { type: "text"; text: string } =>
        typeof block === "object" &&
        block !== null &&
        block.type === "text" &&
        typeof block.text === "string",
    )
    .map((block) => block.text)
    .join("\n");
}

// A line of a fact ends with its source: a policy slug in brackets, maybe
// followed by a full stop.
const sourced = /\[([a-z0-9-]+)\]\.?$/;

/**
 * The researcher's lines that don't end with a real policy's slug in
 * brackets. Every non-empty line is a fact, so an empty list means every fact
 * has its source. An output of exactly NO FACTS has none to check.
 */
export function unsourcedFacts(output: string): string[] {
  const lines = output
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  if (lines.length === 1 && lines[0] === noFacts) return [];
  if (lines.length === 0) return [""];
  return lines.filter((line) => {
    const slug = sourced.exec(line)?.[1];
    return slug === undefined || !isPolicySlug(slug);
  });
}

/** What the editor decided, or why its answer can't be read as either. */
export type Verdict =
  | { verdict: "approved" }
  | { verdict: "revise"; edits: string[] }
  | { verdict: "invalid"; why: string };

const numberedEdit = /^\d+[.)]\s+\S/;

/** Reads the editor's answer: APPROVED alone, or REVISE with numbered edits. */
export function editorVerdict(output: string): Verdict {
  const text = output.trim();
  if (/^APPROVED\.?$/.test(text)) return { verdict: "approved" };
  if (text.startsWith("APPROVED")) {
    return {
      verdict: "invalid",
      why: "APPROVED must stand alone, with nothing after it",
    };
  }
  if (!text.startsWith("REVISE")) {
    return {
      verdict: "invalid",
      why: "the answer must start with APPROVED or REVISE",
    };
  }
  const edits = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => numberedEdit.test(line));
  if (edits.length === 0) {
    return { verdict: "invalid", why: "REVISE has no numbered edits" };
  }
  return { verdict: "revise", edits };
}

const block = (reason: string): HookJSONOutput => ({
  decision: "block",
  reason,
});

// A line as the block reason quotes it: short, so a long fact doesn't fill it.
const quoted = (line: string) =>
  JSON.stringify(line.length > 120 ? `${line.slice(0, 119)}…` : line);

/**
 * guardrail, a PostToolUse hook on the Agent tool: it checks what the
 * researcher and the editor handed back, and blocks with a reason that tells
 * the orchestrator to run that agent again. The writer passes: the editor
 * checks that each of its claims traces to a fact.
 */
export const guardrail: HookCallback = async (input) => {
  if (
    input.hook_event_name !== "PostToolUse" ||
    input.tool_name !== agentTool
  ) {
    return {};
  }
  const agent = agentInput(input.tool_input).subagent_type;
  if (!isSubagent(agent) || agent === "writer") return {};

  const output = subagentText(input.tool_response);
  if (output === undefined) {
    return block(
      `The ${agent} ran in the background, so there is no result yet. Run the ${agent} again in the foreground.`,
    );
  }

  if (agent === "researcher") {
    const unsourced = unsourcedFacts(output);
    if (unsourced.length === 0) return {};
    const lines = unsourced.slice(0, 3).map(quoted).join(", ");
    return block(
      `The researcher's output has facts without a source: ${lines}. Every line must be one fact ending with the slug of the policy it came from in brackets, such as [customer-refunds], or the whole output must be ${noFacts}. Run the researcher again.`,
    );
  }

  const verdict = editorVerdict(output);
  if (verdict.verdict !== "invalid") return {};
  return block(
    `The editor's answer can't be used: ${verdict.why}. The editor answers APPROVED alone, or REVISE followed by numbered edits (1. …, 2. …). Run the editor again.`,
  );
};

/** One traced moment of a run. Holds no question text and no tool input. */
export type TraceEntry = {
  /** The agent that made the call: a subagent's name, or the orchestrator. */
  agent: string;
  /**
   * A handoff to a subagent and its return, a handoff or return a hook
   * refused, or any other tool's call and result.
   */
  event: "handoff" | "return" | "blocked" | "call" | "result";
  tool: string;
  /** For a handoff and its return, the subagent run. */
  subagent?: string;
  /** When it happened, as an ISO 8601 time. */
  time: string;
};

/** The name the trace gives the main thread. */
export const orchestrator = "orchestrator";

/**
 * A record hook, for both PreToolUse and PostToolUse on every tool, and the
 * trace it fills. `watch` wraps another hook, so a call it refuses or a
 * return it blocks is traced too. `now` is the clock, so tests can fix the time, and `onEntry`
 * hears each entry as it is traced.
 */
export function createRecorder(
  now: () => Date = () => new Date(),
  onEntry?: (entry: TraceEntry) => void,
): {
  record: HookCallback;
  watch: (hook: HookCallback) => HookCallback;
  trace: TraceEntry[];
} {
  const trace: TraceEntry[] = [];
  const push = (entry: TraceEntry) => {
    trace.push(entry);
    onEntry?.(entry);
  };
  const record: HookCallback = async (input: HookInput) => {
    if (
      input.hook_event_name !== "PreToolUse" &&
      input.hook_event_name !== "PostToolUse"
    ) {
      return {};
    }
    const before = input.hook_event_name === "PreToolUse";
    const entry: TraceEntry = {
      agent: input.agent_type ?? orchestrator,
      event: before ? "call" : "result",
      tool: input.tool_name,
      time: now().toISOString(),
    };
    if (input.tool_name === agentTool) {
      // foreground refuses any other agent, which then never runs: watch
      // traces that as blocked.
      if (!isSubagent(agentInput(input.tool_input).subagent_type)) return {};
      entry.event = before ? "handoff" : "return";
      const subagent = agentInput(input.tool_input).subagent_type;
      if (typeof subagent === "string") entry.subagent = subagent;
    }
    push(entry);
    return {};
  };
  const watch =
    (hook: HookCallback): HookCallback =>
    async (input, toolUseID, options) => {
      const output = await hook(input, toolUseID, options);
      const refused =
        ("decision" in output && output.decision === "block") ||
        ("hookSpecificOutput" in output &&
          output.hookSpecificOutput?.hookEventName === "PreToolUse" &&
          output.hookSpecificOutput.permissionDecision === "deny");
      if (refused) {
        const blocked: TraceEntry = {
          agent: input.agent_type ?? orchestrator,
          event: "blocked",
          tool: "tool_name" in input ? input.tool_name : "",
          time: now().toISOString(),
        };
        const subagent =
          "tool_input" in input
            ? agentInput(input.tool_input).subagent_type
            : undefined;
        if (typeof subagent === "string") blocked.subagent = subagent;
        push(blocked);
      }
      return output;
    };
  return { record, watch, trace };
}

/** How many drafts the writer may write: the first and 2 revisions. */
export const maxDrafts = 3;

/**
 * The revision limit and the editor's last verdict, kept in code. `gate`, a
 * PreToolUse hook on the Agent tool, refuses a fourth draft, and `watch`, a
 * PostToolUse hook on it, counts the writer's drafts and keeps the verdict on
 * the latest one, which `approved` reads: the orchestrator's APPROVED counts
 * only when the editor approved the last draft.
 */
export function createRevisionGate(): {
  gate: HookCallback;
  watch: HookCallback;
  approved: () => boolean;
  drafts: () => number;
} {
  let drafts = 0;
  let verdict: Verdict | undefined;
  const subagentOf = (input: HookInput) =>
    "tool_name" in input && input.tool_name === agentTool
      ? agentInput(input.tool_input).subagent_type
      : undefined;

  const gate: HookCallback = async (input) => {
    if (input.hook_event_name !== "PreToolUse") return {};
    if (subagentOf(input) !== "writer" || drafts < maxDrafts) return {};
    return {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: `The draft went back to the writer ${maxDrafts - 1} times already. End with NOT APPROVED, the latest draft and the editor's remaining edits.`,
      },
    };
  };

  const watch: HookCallback = async (input) => {
    if (input.hook_event_name !== "PostToolUse") return {};
    const subagent = subagentOf(input);
    const output = subagentText(input.tool_response);
    if (output === undefined) return {};
    if (subagent === "writer") {
      drafts += 1;
      verdict = undefined;
    } else if (subagent === "editor") {
      const read = editorVerdict(output);
      if (read.verdict !== "invalid") verdict = read;
    }
    return {};
  };

  return {
    gate,
    watch,
    approved: () => drafts > 0 && verdict?.verdict === "approved",
    drafts: () => drafts,
  };
}
