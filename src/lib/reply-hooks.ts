// The reply pipeline's rules, as hooks the Claude Agent SDK runs around each
// tool call, so they hold whatever the models write. foreground keeps every
// subagent in the foreground, guardrail checks what the researcher and the
// editor hand back, a revision gate ties the editor's verdict to the latest
// draft, and a recorder traces every call and handoff. They import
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

/** What the researcher answers when no document covers the question. */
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

// A line of a fact ends with its source: a document's slug in brackets, maybe
// followed by a full stop.
const sourced = /\[([a-z0-9-]+)\]\.?$/;

/**
 * The researcher's lines that don't end with a source's slug in brackets: a
 * real policy's, or with `isSource`, a document the researcher found or read. Every
 * non-empty line is a fact, so an empty list means every fact has its source.
 * An output of exactly NO FACTS has none to check.
 */
export function unsourcedFacts(
  output: string,
  isSource: (slug: string) => boolean = isPolicySlug,
): string[] {
  const lines = output
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  if (lines.length === 1 && lines[0] === noFacts) return [];
  if (lines.length === 0) return [""];
  return lines.filter((line) => {
    const slug = sourced.exec(line)?.[1];
    return slug === undefined || !isSource(slug);
  });
}

/** What the editor decided, or why its answer can't be read as either. */
export type Verdict =
  | { verdict: "approved" }
  | { verdict: "revise"; edits: string[] }
  | { verdict: "invalid"; why: string };

const numberedEdit = /^\d+[.)]\s+\S/;

// A line as a reason quotes it: short, so a long line doesn't fill it.
const quoted = (line: string) =>
  JSON.stringify(line.length > 120 ? `${line.slice(0, 119)}…` : line);

/**
 * Reads the editor's answer: APPROVED alone, or REVISE alone on its first
 * line, then only numbered edits.
 */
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
  const [first, ...rest] = text.split("\n").map((line) => line.trim());
  if (!/^REVISE:?$/.test(first)) {
    return {
      verdict: "invalid",
      why: "REVISE must stand alone on its first line",
    };
  }
  const edits = rest.filter((line) => line !== "");
  if (!edits.some((line) => numberedEdit.test(line))) {
    return { verdict: "invalid", why: "REVISE has no numbered edits" };
  }
  const stray = edits.find((line) => !numberedEdit.test(line));
  if (stray !== undefined) {
    return {
      verdict: "invalid",
      why: `every line after REVISE must be a numbered edit, not ${quoted(stray)}`,
    };
  }
  return { verdict: "revise", edits };
}

const block = (reason: string): HookJSONOutput => ({
  decision: "block",
  reason,
});

/**
 * A guardrail, a PostToolUse hook on the Agent tool: it checks what the
 * researcher and the editor handed back, and blocks with a reason that tells
 * the orchestrator to run that agent again. The writer passes: the editor
 * checks that each of its claims traces to a fact. `isSource` says which
 * slugs a fact may cite: by default any real policy's, in a run the ones the
 * researcher found or read (createSources).
 */
export const createGuardrail =
  (isSource: (slug: string) => boolean = isPolicySlug): HookCallback =>
  async (input) => {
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
      const unsourced = unsourcedFacts(output, isSource);
      if (unsourced.length === 0) return {};
      const lines = unsourced.slice(0, 3).map(quoted).join(", ");
      return block(
        `The researcher's output has facts without a source it found or read: ${lines}. Every line must be one fact ending with the slug of the document it came from in brackets, such as [customer-refunds], from a document its find found or it read with cat, or the whole output must be ${noFacts}. Run the researcher again.`,
      );
    }

    const verdict = editorVerdict(output);
    if (verdict.verdict !== "invalid") return {};
    return block(
      `The editor's answer can't be used: ${verdict.why}. The editor answers APPROVED alone, or REVISE alone on its first line followed by numbered edits only (1. …, 2. …). Run the editor again.`,
    );
  };

/** The guardrail that accepts any real policy's slug as a source. */
export const guardrail: HookCallback = createGuardrail();

/**
 * The documents the researcher found or read in its current run, which its
 * facts may cite. `found` hears each slug the knowledge tools return, and
 * `start`, a PreToolUse hook on the Agent tool, empties the list when the
 * researcher runs again, so a fact can't cite what an earlier run saw.
 */
export function createSources(): {
  found: (slug: string) => void;
  start: HookCallback;
  has: (slug: string) => boolean;
} {
  const seen = new Set<string>();
  return {
    found: (slug) => void seen.add(slug),
    start: async (input) => {
      if (
        input.hook_event_name === "PreToolUse" &&
        input.tool_name === agentTool &&
        agentInput(input.tool_input).subagent_type === "researcher"
      ) {
        seen.clear();
      }
      return {};
    },
    has: (slug) => seen.has(slug),
  };
}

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

// Text as the draft check compares it: the same words, whatever the spacing.
const words = (text: string) => text.trim().replace(/\s+/g, " ");

/**
 * The revision limit, the latest draft and the editor's verdict on it, kept
 * in code. `gate`, a PreToolUse hook on the Agent tool, refuses a fourth
 * draft, and an editor run whose prompt doesn't hold the latest draft word
 * for word. `watch`, a PostToolUse hook on it, keeps each draft the writer
 * returns, and the editor's verdict only when it reviewed the latest one.
 * `approved` reads it, and `draft` gives the draft it is about: the
 * orchestrator's APPROVED counts only when the editor approved that draft.
 */
export function createRevisionGate(): {
  gate: HookCallback;
  watch: HookCallback;
  approved: () => boolean;
  drafts: () => number;
  draft: () => string | undefined;
} {
  let drafts = 0;
  let draft: string | undefined;
  let verdict: Verdict | undefined;
  // The draft each editor run was given, by its tool use id.
  const reviewing = new Map<string, string>();
  const subagentOf = (input: HookInput) =>
    "tool_name" in input && input.tool_name === agentTool
      ? agentInput(input.tool_input).subagent_type
      : undefined;

  const deny = (reason: string): HookJSONOutput => ({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: reason,
    },
  });

  const gate: HookCallback = async (input) => {
    if (input.hook_event_name !== "PreToolUse") return {};
    const subagent = subagentOf(input);
    if (subagent === "writer" && drafts >= maxDrafts) {
      return deny(
        `The draft went back to the writer ${maxDrafts - 1} times already. End with NOT APPROVED, the latest draft and the editor's remaining edits.`,
      );
    }
    if (subagent !== "editor") return {};
    if (draft === undefined) {
      return deny("There is no draft to review yet. Run the writer first.");
    }
    const prompt = agentInput(input.tool_input).prompt;
    if (typeof prompt !== "string" || !words(prompt).includes(words(draft))) {
      return deny(
        "Give the editor the writer's latest draft word for word, with the question and the facts. Run the editor again.",
      );
    }
    reviewing.set(input.tool_use_id, draft);
    return {};
  };

  const watch: HookCallback = async (input) => {
    if (input.hook_event_name !== "PostToolUse") return {};
    const subagent = subagentOf(input);
    const reviewed = reviewing.get(input.tool_use_id);
    reviewing.delete(input.tool_use_id);
    const output = subagentText(input.tool_response);
    if (output === undefined) return {};
    if (subagent === "writer") {
      drafts += 1;
      draft = output.trim();
      verdict = undefined;
    } else if (subagent === "editor" && reviewed === draft) {
      // A verdict on an older draft, such as one that ran alongside a new
      // draft, says nothing about the latest one.
      const read = editorVerdict(output);
      if (read.verdict !== "invalid") verdict = read;
    }
    return {};
  };

  return {
    gate,
    watch,
    approved: () => draft !== undefined && verdict?.verdict === "approved",
    drafts: () => drafts,
    draft: () => draft,
  };
}
