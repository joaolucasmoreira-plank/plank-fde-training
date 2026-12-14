import { describe, expect, it } from "vitest";

import type { Policy } from "./policies.ts";
import {
  createRecorder,
  createRevisionGate,
  createSources,
} from "./reply-hooks.ts";
import {
  knowledgeMcpServer,
  replyAgents,
  replyOptions,
  replyUsage,
  runReply,
  replyOutcome,
} from "./reply.ts";

const policies: Policy[] = [
  {
    slug: "customer-refunds",
    title: "Customer refunds",
    owner: "Support",
    updated: "2026-06-30",
    summary: "What support agents can refund.",
    body: "- Refunds up to $200 per order",
  },
];

const knowledge = [
  "mcp__knowledge__search_knowledge_base",
  "mcp__knowledge__read_policy",
];

describe("knowledgeMcpServer", () => {
  it("serves both knowledge base tools from an in-process server named knowledge", () => {
    const { server, tools } = knowledgeMcpServer(policies);

    expect(server).toMatchObject({ type: "sdk", name: "knowledge" });
    expect(tools).toEqual(knowledge);
  });
});

describe("replyAgents", () => {
  const agents = replyAgents(knowledge);

  it("runs the researcher on Haiku with the knowledge base tools only", () => {
    expect(agents.researcher).toMatchObject({
      model: "claude-haiku-5-5",
      tools: knowledge,
    });
    expect(agents.researcher.prompt).toContain("in brackets");
  });

  it("runs the writer and the editor on Sonnet with no tools", () => {
    for (const name of ["writer", "editor"]) {
      expect(agents[name]).toMatchObject({
        model: "claude-sonnet-5-5",
        tools: [],
      });
    }
    expect(agents.editor.prompt).toContain("APPROVED alone");
  });

  it("gives the orchestrator the Agent tool only, and the workflow with at most 2 revisions", () => {
    expect(agents.orchestrator).toMatchObject({
      model: "claude-sonnet-5-5",
      tools: ["Agent"],
    });
    expect(agents.orchestrator.prompt).toContain("at most 2 times");
    expect(agents.orchestrator.prompt).toContain("NOT APPROVED");
  });
});

describe("replyOptions", () => {
  const options = replyOptions(
    policies,
    createRecorder(),
    createRevisionGate(),
    createSources(),
    new AbortController(),
  );

  it("runs as the orchestrator, with only the pipeline's own settings", () => {
    expect(options).toMatchObject({
      agent: "orchestrator",
      tools: ["Agent"],
      allowedTools: ["Agent", ...knowledge],
      permissionMode: "dontAsk",
      settingSources: [],
      strictMcpConfig: true,
    });
    expect(Object.keys(options.mcpServers ?? {})).toEqual(["knowledge"]);
  });

  it("puts foreground and guardrail on the Agent tool, and record on every tool", () => {
    expect(options.hooks?.PreToolUse?.map((m) => m.matcher)).toEqual([
      "Agent",
      undefined,
    ]);
    expect(options.hooks?.PostToolUse?.map((m) => m.matcher)).toEqual([
      "Agent",
      undefined,
    ]);
  });
});

describe("replyOutcome", () => {
  it("reads an approved reply", () => {
    expect(replyOutcome("APPROVED\n\nYou can refund up to $200.")).toEqual({
      status: "approved",
      text: "You can refund up to $200.",
    });
  });

  it("reads a draft left for a person", () => {
    expect(replyOutcome("NOT APPROVED\nDraft\n\n1. Fix it.")).toEqual({
      status: "not_approved",
      text: "Draft\n\n1. Fix it.",
    });
  });

  it("calls anything else unfinished, keeping its text", () => {
    expect(replyOutcome(" I couldn't run the editor. ")).toEqual({
      status: "unfinished",
      text: "I couldn't run the editor.",
    });
  });
});

describe("replyUsage", () => {
  it("counts every token sent, cache reads and writes included, at the SDK's dollars", () => {
    expect(
      replyUsage({
        "claude-haiku-5-5": {
          inputTokens: 100,
          outputTokens: 50,
          cacheReadInputTokens: 2000,
          cacheCreationInputTokens: 300,
          webSearchRequests: 0,
          costUSD: 0.0042,
          contextWindow: 200_000,
          maxOutputTokens: 32_000,
        },
      }),
    ).toEqual([
      {
        model: "claude-haiku-5-5",
        inputTokens: 2400,
        outputTokens: 50,
        dollars: 0.0042,
      },
    ]);
  });
});

describe("runReply", () => {
  it("starts nothing when the caller cancelled before the run", async () => {
    const controller = new AbortController();
    controller.abort();

    expect(
      await runReply("Can I refund $250?", {
        policies,
        signal: controller.signal,
      }),
    ).toEqual({
      status: "unfinished",
      text: "The run was cancelled before a reply was approved.",
      trace: [],
      dollars: 0,
      usage: [],
    });
  });
});
