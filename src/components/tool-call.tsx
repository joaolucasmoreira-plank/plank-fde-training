import { cn } from "cn";

import { inputSummary, showValue, toolState } from "@/lib/chat-view";

/** The parts of an AI SDK tool part a card needs, static or dynamic. */
export type ToolCallPart = {
  toolName: string;
  state: string;
  input?: unknown;
  output?: unknown;
  errorText?: string;
};

/**
 * One tool call, as a card that can be collapsed: its name, the input in one
 * line and its state on top, then the input while it runs, and the output or
 * the error once it's done.
 */
export function ToolCall({
  part,
  live,
}: {
  part: ToolCallPart;
  live: boolean;
}) {
  const state = toolState(part.state, live);
  const summary = inputSummary(part.input);
  const body =
    state === "Done"
      ? showValue(part.output) || "No output."
      : state === "Failed"
        ? part.errorText || "The tool failed."
        : state === "Denied"
          ? "The tool call was denied."
          : showValue(part.input) || "…";

  return (
    <details open className="group rounded-lg border bg-card text-sm">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-3.5 py-2.5 [&::-webkit-details-marker]:hidden">
        <span className="font-semibold">{part.toolName}</span>
        {summary && (
          <span className="min-w-0 truncate font-mono text-[0.8125rem] text-muted-foreground">
            {summary}
          </span>
        )}
        <span
          className={cn(
            "shrink-0 text-muted-foreground",
            state === "Running" && "animate-pulse",
            state === "Failed" && "text-destructive",
          )}
        >
          {state}
        </span>
        <span
          aria-hidden
          className="ml-auto shrink-0 text-muted-foreground transition-transform group-open:rotate-180"
        >
          ▾
        </span>
      </summary>
      <div className="border-t px-3.5 py-2.5">
        <p className="mb-1 text-xs font-semibold text-muted-foreground">
          {state === "Running" || state === "Stopped"
            ? "Input"
            : state === "Done"
              ? "Output"
              : "Error"}
        </p>
        <pre
          className={cn(
            "font-mono text-[0.8125rem] leading-6 break-words whitespace-pre-wrap",
            state === "Failed" && "text-destructive",
          )}
        >
          {body}
        </pre>
      </div>
    </details>
  );
}
