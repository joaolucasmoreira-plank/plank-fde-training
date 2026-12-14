import type {
  HookInput,
  PostToolUseHookInput,
  PreToolUseHookInput,
  SyncHookJSONOutput,
} from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, it } from "vitest";

import {
  createRecorder,
  createRevisionGate,
  editorVerdict,
  foreground,
  guardrail,
  subagentText,
  unsourcedFacts,
} from "./reply-hooks.ts";

const base = { session_id: "s", transcript_path: "/t", cwd: "/" };
const options = { signal: new AbortController().signal };

function pre(
  tool_name: string,
  tool_input: unknown,
  extra: Partial<PreToolUseHookInput> = {},
): PreToolUseHookInput {
  return {
    ...base,
    hook_event_name: "PreToolUse",
    tool_name,
    tool_input,
    tool_use_id: "t1",
    ...extra,
  };
}

function post(
  tool_name: string,
  tool_input: unknown,
  text: string,
  extra: Partial<PostToolUseHookInput> = {},
): PostToolUseHookInput {
  return {
    ...base,
    hook_event_name: "PostToolUse",
    tool_name,
    tool_input,
    tool_response: { status: "completed", content: [{ type: "text", text }] },
    tool_use_id: "t1",
    ...extra,
  };
}

const call = (subagent: string) => ({
  description: `Run the ${subagent}`,
  prompt: "Can a support agent approve a $250 refund alone?",
  subagent_type: subagent,
});

const run = async (hook: typeof guardrail, input: HookInput) =>
  (await hook(input, "t1", options)) as SyncHookJSONOutput;

describe("guardrail", () => {
  it("blocks a researcher output with an unsourced fact, telling the orchestrator to run it again", async () => {
    const output = await run(
      guardrail,
      post(
        "Agent",
        call("researcher"),
        "Support agents can refund up to $200 per order [customer-refunds]\nRefunds over $200 need the support lead's approval",
      ),
    );

    expect(output.decision).toBe("block");
    expect(output.reason).toContain(
      '"Refunds over $200 need the support lead\'s approval"',
    );
    expect(output.reason).toMatch(/Run the researcher again\.$/);
  });

  it("blocks a fact whose source isn't a real policy", async () => {
    const output = await run(
      guardrail,
      post("Agent", call("researcher"), "Refunds take 14 days [policy]"),
    );

    expect(output.decision).toBe("block");
  });

  it("blocks an editor's REVISE without numbered edits, telling the orchestrator to run it again", async () => {
    const output = await run(
      guardrail,
      post(
        "Agent",
        call("editor"),
        "REVISE\nThe draft promises more than the facts say.",
      ),
    );

    expect(output.decision).toBe("block");
    expect(output.reason).toContain("REVISE has no numbered edits");
    expect(output.reason).toMatch(/Run the editor again\.$/);
  });

  it("blocks an editor answer that is neither APPROVED nor REVISE", async () => {
    const output = await run(
      guardrail,
      post("Agent", call("editor"), "Looks good to me!"),
    );

    expect(output.decision).toBe("block");
  });

  it("blocks a subagent that ran in the background, with no result yet", async () => {
    const output = await run(guardrail, {
      ...post("Agent", call("researcher"), ""),
      tool_response: { status: "async_launched", agentId: "a1" },
    });

    expect(output.decision).toBe("block");
    expect(output.reason).toContain("in the foreground");
  });

  it("lets through a researcher output whose facts all have sources", async () => {
    const output = await run(
      guardrail,
      post(
        "Agent",
        call("researcher"),
        "- Support agents can refund up to $200 per order [customer-refunds]\n\nRefunds over $200 go to the support lead [customer-refunds].",
      ),
    );

    expect(output).toEqual({});
  });

  it("lets through a researcher output of NO FACTS", async () => {
    expect(
      await run(guardrail, post("Agent", call("researcher"), "NO FACTS")),
    ).toEqual({});
  });

  it("lets through a REVISE with numbered edits, and APPROVED alone", async () => {
    expect(
      await run(
        guardrail,
        post(
          "Agent",
          call("editor"),
          "REVISE\n1. Remove the claim that refunds are instant.\n2) Add the source after the $200 limit.",
        ),
      ),
    ).toEqual({});
    expect(
      await run(guardrail, post("Agent", call("editor"), "APPROVED")),
    ).toEqual({});
  });

  it("lets the writer's draft through: the editor checks it", async () => {
    expect(
      await run(guardrail, post("Agent", call("writer"), "Anything at all.")),
    ).toEqual({});
  });

  it("leaves other tools alone", async () => {
    expect(
      await run(
        guardrail,
        post("mcp__knowledge__read_policy", { slug: "x" }, "unsourced"),
      ),
    ).toEqual({});
  });
});

describe("foreground", () => {
  it("sets run_in_background: false on an Agent call, keeping the rest of its input", async () => {
    const output = await run(foreground, pre("Agent", call("researcher")));

    expect(output.hookSpecificOutput).toEqual({
      hookEventName: "PreToolUse",
      permissionDecision: "allow",
      updatedInput: { ...call("researcher"), run_in_background: false },
    });
  });

  it("drops any field that would change how the subagent runs", async () => {
    const output = await run(
      foreground,
      pre("Agent", {
        ...call("writer"),
        model: "opus",
        isolation: "worktree",
        name: "w",
      }),
    );

    expect(output.hookSpecificOutput).toMatchObject({
      updatedInput: { ...call("writer"), run_in_background: false },
    });
    expect(
      Object.keys(
        (output.hookSpecificOutput as { updatedInput: object }).updatedInput,
      ),
    ).toEqual(["description", "prompt", "subagent_type", "run_in_background"]);
  });

  it("overrides an Agent call that asked for the background", async () => {
    const output = await run(
      foreground,
      pre("Agent", { ...call("writer"), run_in_background: true }),
    );

    expect(output.hookSpecificOutput).toMatchObject({
      updatedInput: { run_in_background: false },
    });
  });

  it("refuses a subagent outside the pipeline", async () => {
    const output = await run(foreground, pre("Agent", call("general-purpose")));

    expect(output.hookSpecificOutput).toMatchObject({
      permissionDecision: "deny",
    });
  });

  it("leaves other tools alone", async () => {
    expect(
      await run(foreground, pre("mcp__knowledge__read_policy", { slug: "x" })),
    ).toEqual({});
  });
});

describe("createRecorder", () => {
  it("traces a handoff and a tool call, each with its agent and time", async () => {
    let tick = 0;
    const { record, trace } = createRecorder(
      () => new Date(Date.UTC(2026, 11, 14, 18, 0, tick++)),
    );

    await record(pre("Agent", call("researcher")), "t1", options);
    await record(
      pre(
        "mcp__knowledge__search_knowledge_base",
        { question: "refund" },
        { agent_type: "researcher", agent_id: "a1" },
      ),
      "t2",
      options,
    );
    await record(
      post(
        "mcp__knowledge__search_knowledge_base",
        { question: "refund" },
        "[]",
        { agent_type: "researcher", agent_id: "a1" },
      ),
      "t2",
      options,
    );
    await record(
      post("Agent", call("researcher"), "NO FACTS", {
        agent_type: "orchestrator",
      }),
      "t1",
      options,
    );

    expect(trace).toEqual([
      {
        agent: "orchestrator",
        event: "handoff",
        tool: "Agent",
        subagent: "researcher",
        time: "2026-12-14T18:00:00.000Z",
      },
      {
        agent: "researcher",
        event: "call",
        tool: "mcp__knowledge__search_knowledge_base",
        time: "2026-12-14T18:00:01.000Z",
      },
      {
        agent: "researcher",
        event: "result",
        tool: "mcp__knowledge__search_knowledge_base",
        time: "2026-12-14T18:00:02.000Z",
      },
      {
        agent: "orchestrator",
        event: "return",
        tool: "Agent",
        subagent: "researcher",
        time: "2026-12-14T18:00:03.000Z",
      },
    ]);
  });

  it("traces a return the guardrail blocked, and passes the guardrail's answer on", async () => {
    const { watch, trace } = createRecorder(
      () => new Date("2026-12-14T18:00:00.000Z"),
    );
    const watched = watch(guardrail);

    const blocked = await run(
      watched,
      post("Agent", call("researcher"), "Refunds take 14 days"),
    );
    const passed = await run(
      watched,
      post(
        "Agent",
        call("researcher"),
        "Refunds take 14 days [customer-refunds]",
      ),
    );

    expect(blocked.decision).toBe("block");
    expect(passed).toEqual({});
    expect(trace).toEqual([
      {
        agent: "orchestrator",
        event: "blocked",
        tool: "Agent",
        subagent: "researcher",
        time: "2026-12-14T18:00:00.000Z",
      },
    ]);
  });

  it("traces a handoff foreground refuses as blocked, never as a handoff", async () => {
    const { record, watch, trace } = createRecorder(
      () => new Date("2026-12-14T18:00:00.000Z"),
    );

    await run(watch(foreground), pre("Agent", call("general-purpose")));
    await record(pre("Agent", call("general-purpose")), "t1", options);

    expect(trace).toEqual([
      {
        agent: "orchestrator",
        event: "blocked",
        tool: "Agent",
        subagent: "general-purpose",
        time: "2026-12-14T18:00:00.000Z",
      },
    ]);
  });

  it("keeps no question text or tool input", async () => {
    const { record, trace } = createRecorder();

    await record(pre("Agent", call("writer")), "t1", options);

    expect(JSON.stringify(trace)).not.toContain("refund");
  });
});

describe("unsourcedFacts", () => {
  it("counts an empty output as unsourced", () => {
    expect(unsourcedFacts("  \n")).toEqual([""]);
  });

  it("finds a preamble line, which has no source", () => {
    expect(
      unsourcedFacts("Here are the facts:\nRefunds [customer-refunds]"),
    ).toEqual(["Here are the facts:"]);
  });
});

describe("editorVerdict", () => {
  it("reads the numbered edits of a REVISE", () => {
    expect(editorVerdict("REVISE\n1. Shorten it.\n2. Cite it.")).toEqual({
      verdict: "revise",
      edits: ["1. Shorten it.", "2. Cite it."],
    });
  });

  it("refuses APPROVED with more after it", () => {
    expect(editorVerdict("APPROVED, but shorten it").verdict).toBe("invalid");
  });
});

describe("subagentText", () => {
  it("joins the text blocks of a finished run", () => {
    expect(
      subagentText({
        status: "completed",
        content: [
          { type: "text", text: "a" },
          { type: "image" },
          { type: "text", text: "b" },
        ],
      }),
    ).toBe("a\nb");
  });

  it("has nothing for a run started in the background", () => {
    expect(subagentText({ status: "async_launched" })).toBeUndefined();
  });
});

describe("createRevisionGate", () => {
  const draft = (gate: ReturnType<typeof createRevisionGate>) =>
    run(gate.watch, post("Agent", call("writer"), "A draft."));
  const edit = (gate: ReturnType<typeof createRevisionGate>, text: string) =>
    run(gate.watch, post("Agent", call("editor"), text));

  it("lets the writer draft once and revise twice, then refuses a fourth draft", async () => {
    const gate = createRevisionGate();

    for (let i = 0; i < 3; i++) {
      expect(await run(gate.gate, pre("Agent", call("writer")))).toEqual({});
      await draft(gate);
      await edit(gate, "REVISE\n1. Shorten it.");
    }
    const output = await run(gate.gate, pre("Agent", call("writer")));

    expect(gate.drafts()).toBe(3);
    expect(output.hookSpecificOutput).toMatchObject({
      permissionDecision: "deny",
    });
    expect(await run(gate.gate, pre("Agent", call("editor")))).toEqual({});
  });

  it("counts as approved only when the editor approved the latest draft", async () => {
    const gate = createRevisionGate();
    expect(gate.approved()).toBe(false);

    await draft(gate);
    await edit(gate, "APPROVED");
    expect(gate.approved()).toBe(true);

    await draft(gate);
    expect(gate.approved()).toBe(false);

    await edit(gate, "Looks fine");
    expect(gate.approved()).toBe(false);
  });
});
