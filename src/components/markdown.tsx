import { memo } from "react";
import rehypeHighlight from "rehype-highlight";

import { PlainMarkdown } from "@/components/plain-markdown";

const rehypePlugins = [rehypeHighlight];

/** A model's reply as Markdown, with fenced code highlighted. */
export const ChatMarkdown = memo(function ChatMarkdown({
  text,
}: {
  text: string;
}) {
  return <PlainMarkdown text={text} rehypePlugins={rehypePlugins} />;
});
