import { memo } from "react";
import { getToolName, isToolUIPart, type UIMessage } from "ai";

import { ChatMarkdown } from "@/components/markdown";
import { ToolCall } from "@/components/tool-call";

/**
 * One message: the person's as a bubble on the right; WorkBot's as Markdown
 * for its text and a ToolCall card for each tool it called, in order.
 */
export const Message = memo(function Message({
  message,
  live = false,
}: {
  message: UIMessage;
  /** Whether this is the reply streaming now, so its tool calls may still run. */
  live?: boolean;
}) {
  if (message.role === "user") {
    const text = message.parts
      .map((part) => (part.type === "text" ? part.text : ""))
      .join("");
    return (
      <div className="flex justify-end">
        <p className="max-w-[85%] rounded-lg bg-muted px-3 py-2 text-sm leading-6 break-words whitespace-pre-wrap">
          {text}
        </p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {message.parts.map((part, index) => {
        if (part.type === "text") {
          return part.text ? (
            <ChatMarkdown key={index} text={part.text} />
          ) : null;
        }
        if (isToolUIPart(part)) {
          return (
            <ToolCall
              key={part.toolCallId}
              live={live}
              part={{
                toolName: getToolName(part),
                state: part.state,
                input: part.input,
                output: "output" in part ? part.output : undefined,
                errorText: "errorText" in part ? part.errorText : undefined,
              }}
            />
          );
        }
        // Step markers, reasoning and sources aren't shown.
        return null;
      })}
    </div>
  );
});
