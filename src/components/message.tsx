import { memo, use, useEffect, useState, type ComponentType } from "react";
import { getToolName, isToolUIPart, type UIMessage } from "ai";

import { DocumentTitlesContext } from "@/components/document-titles";
import { PlainMarkdown } from "@/components/plain-markdown";
import { TicketDraft } from "@/components/ticket-draft";
import { ToolCall } from "@/components/tool-call";
import { draftOf } from "@/lib/chat-view";
import type { DocumentTitles } from "@/lib/source-links";

/**
 * A line that may open a fenced block, with ``` or ~~~, in a list or a quote
 * too. A match that isn't one only loads the highlighter for nothing.
 */
const fence = /^[ \t>]*(?:(?:[-*+]|\d+[.)])[ \t]+)*(?:```|~~~)/m;

type MarkdownProps = {
  text: string;
  titles: DocumentTitles;
  linksTo: readonly string[];
};

const noLinks: readonly string[] = [];
type Highlighted = ComponentType<MarkdownProps>;
let loading: Promise<Highlighted> | undefined;

/** Loads the highlighter once; a failed load is tried again next time. */
function loadHighlighter(): Promise<Highlighted> {
  loading ??= import("@/components/markdown").then(
    (module) => module.ChatMarkdown,
    (error: unknown) => {
      loading = undefined;
      throw error;
    },
  );
  return loading;
}

/**
 * Text with a fenced block: shown whole and plain at once, then highlighted
 * once the highlighter has loaded. If it can't load, the plain text stays.
 */
function CodeText(props: MarkdownProps) {
  const [Highlighted, setHighlighted] = useState<Highlighted | null>(null);
  useEffect(() => {
    let current = true;
    loadHighlighter().then(
      (component) => {
        if (current) setHighlighted(() => component);
      },
      () => {},
    );
    return () => {
      current = false;
    };
  }, []);
  return Highlighted ? (
    <Highlighted {...props} />
  ) : (
    <PlainMarkdown {...props} />
  );
}

/**
 * One message: the person's as a bubble on the right; WorkBot's as Markdown
 * for its text, with the documents it names as links, and a ToolCall card for
 * each tool it called, in order, or a TicketDraft for one that prepared a draft.
 */
export const Message = memo(function Message({
  message,
  linksTo = noLinks,
  live = false,
}: {
  message: UIMessage;
  /** Where its text may link, besides our own pages: any other link shows as text. */
  linksTo?: readonly string[];
  /** Whether this is the reply streaming now, so its tool calls may still run. */
  live?: boolean;
}) {
  const titles = use(DocumentTitlesContext);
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
          if (!part.text) return null;
          return fence.test(part.text) ? (
            <CodeText
              key={index}
              text={part.text}
              titles={titles}
              linksTo={linksTo}
            />
          ) : (
            <PlainMarkdown
              key={index}
              text={part.text}
              titles={titles}
              linksTo={linksTo}
            />
          );
        }
        if (isToolUIPart(part)) {
          const draft = draftOf(getToolName(part), part.output);
          if (draft) return <TicketDraft key={part.toolCallId} {...draft} />;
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
