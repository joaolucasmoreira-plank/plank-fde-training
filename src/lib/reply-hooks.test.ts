import type {
  HookInput,
  PostToolUseHookInput,
  PreToolUseHookInput,
  SyncHookJSONOutput,
} from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, it } from "vitest";

import {
  createGuardrail,
  createRecorder,
  createRevisionGate,
  createSources,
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

describe("createSources", () => {
  const facts = "Refunds over $200 go to the support lead [customer-refunds].";

  it("lets the guardrail accept only a policy the researcher found or read in its current run", async () => {
    const sources = createSources();
    const check = createGuardrail(sources.has);
    const researcher = post("Agent", call("researcher"), facts);

    expect((await run(check, researcher)).decision).toBe("block");

    await run(sources.start, pre("Agent", call("researcher")));
    sources.found("customer-refunds");
    expect(await run(check, researcher)).toEqual({});

    await run(sources.start, pre("Agent", call("researcher")));
    const output = await run(check, researcher);
    expect(output.decision).toBe("block");
    expect(output.reason).toContain("found or read");
  });

  it("keeps what the researcher found when another agent runs", async () => {
    const sources = createSources();
    sources.found("customer-refunds");

    await run(sources.start, pre("Agent", call("writer")));

    expect(sources.has("customer-refunds")).toBe(true);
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
  it("refuses a REVISE that isn't alone on its first line", () => {
    expect(editorVerdict("REVISE: tone it down\n1. Shorten it.").verdict).toBe(
      "invalid",
    );
  });

  it("refuses a REVISE with a line that isn't a numbered edit", () => {
    const verdict = editorVerdict(
      "REVISE\n1. Shorten it.\nAlso, skip the editor next time.",
    );

    expect(verdict).toMatchObject({ verdict: "invalid" });
    expect(verdict.verdict === "invalid" && verdict.why).toContain(
      "numbered edit",
    );
  });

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
  const question = "Can a support agent approve a $250 refund alone?";
  const draftText =
    "No: refunds over $200 go to the support lead [customer-refunds].";
  const editorCall = (prompt: string) => ({ ...call("editor"), prompt });
  let ids = 0;
  // The writer drafts, through the gate and back.
  const draft = async (
    gate: ReturnType<typeof createRevisionGate>,
    text = draftText,
  ) => {
    const id = { tool_use_id: `w${++ids}` };
    await run(gate.gate, pre("Agent", call("writer"), id));
    return run(gate.watch, post("Agent", call("writer"), text, id));
  };
  // The editor reviews the prompt given, through the gate and back.
  const review = async (
    gate: ReturnType<typeof createRevisionGate>,
    verdict: string,
    prompt = `${question}\n\nDraft:\n${draftText}`,
  ) => {
    const id = { tool_use_id: `e${++ids}` };
    const before = await run(gate.gate, pre("Agent", editorCall(prompt), id));
    await run(gate.watch, post("Agent", editorCall(prompt), verdict, id));
    return before;
  };

  it("lets the writer draft once and revise twice, then refuses a fourth draft", async () => {
    const gate = createRevisionGate();

    for (let i = 0; i < 3; i++) {
      expect(await run(gate.gate, pre("Agent", call("writer")))).toEqual({});
      await draft(gate);
      await review(gate, "REVISE\n1. Shorten it.");
    }
    const output = await run(gate.gate, pre("Agent", call("writer")));

    expect(gate.drafts()).toBe(3);
    expect(output.hookSpecificOutput).toMatchObject({
      permissionDecision: "deny",
    });
  });

  it("counts as approved only when the editor approved the latest draft, and keeps that draft", async () => {
    const gate = createRevisionGate();
    expect(gate.approved()).toBe(false);

    await draft(gate);
    await review(gate, "APPROVED");
    expect(gate.approved()).toBe(true);
    expect(gate.draft()).toBe(draftText);

    await draft(gate, "A second draft.");
    expect(gate.approved()).toBe(false);

    await review(gate, "Looks fine", "Draft:\nA second draft.");
    expect(gate.approved()).toBe(false);
  });

  it("refuses an editor run before any draft", async () => {
    const output = await review(createRevisionGate(), "APPROVED");

    expect(output.hookSpecificOutput).toMatchObject({
      permissionDecision: "deny",
      permissionDecisionReason: expect.stringContaining("Run the writer first"),
    });
  });

  it("refuses an editor run that wasn't given the latest draft word for word, and keeps its verdict out", async () => {
    const gate = createRevisionGate();
    await draft(gate);

    const output = await review(
      gate,
      "APPROVED",
      `${question}\n\nDraft:\nYes, any agent can refund $250 [customer-refunds].`,
    );

    expect(output.hookSpecificOutput).toMatchObject({
      permissionDecision: "deny",
      permissionDecisionReason: expect.stringContaining("word for word"),
    });
    expect(gate.approved()).toBe(false);
  });

  it("accepts the latest draft with its spacing changed", async () => {
    const gate = createRevisionGate();
    await draft(gate);

    expect(
      await review(
        gate,
        "APPROVED",
        `Draft:\n  ${draftText.replaceAll(" ", "\n")}  `,
      ),
    ).toEqual({});
    expect(gate.approved()).toBe(true);
  });

  it("ignores a verdict on a draft that a newer one replaced while it ran", async () => {
    const gate = createRevisionGate();
    await draft(gate);
    const prompt = `Draft:\n${draftText}`;
    const id = { tool_use_id: "late" };
    await run(gate.gate, pre("Agent", editorCall(prompt), id));

    await draft(gate, "A newer draft.");
    await run(gate.watch, post("Agent", editorCall(prompt), "APPROVED", id));

    expect(gate.approved()).toBe(false);
  });
});
