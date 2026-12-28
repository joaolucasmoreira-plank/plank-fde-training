import { memo } from "react";
import rehypeHighlight from "rehype-highlight";

import { PlainMarkdown } from "@/components/plain-markdown";
import type { DocumentTitles } from "@/lib/source-links";

const rehypePlugins = [rehypeHighlight];

/** A model's reply as Markdown, with fenced code highlighted. */
export const ChatMarkdown = memo(function ChatMarkdown({
  text,
  linksTo,
  titles,
}: {
  text: string;
  linksTo?: readonly string[];
  titles?: DocumentTitles;
}) {
  return (
    <PlainMarkdown
      text={text}
      linksTo={linksTo}
      titles={titles}
      rehypePlugins={rehypePlugins}
    />
  );
});
