import type { ExtraProps } from "react-markdown";

/** The title of each document a reply may link to, by its path, such as `faq/faq-expenses`. */
export type DocumentTitles = Readonly<Record<string, string>>;

type Element = NonNullable<ExtraProps["node"]>;
type Content = Element["children"][number];

// A <section>/<slug> path, with the slash, `.md` and section's anchor that
// `cat` takes too. A longer path, a web address or another file's name that
// only holds one isn't one.
const PATH =
  /(?<![\w/.:#=-])\/?([a-z0-9-]+\/[a-z0-9-]+)(?:\.md)?(?:#[\w-]*)?(?![\w/-]|\.\w)/g;

/** The text with the path of each document in `titles` as a link, named by its title. */
function linkText(text: string, titles: DocumentTitles): Content[] {
  const parts: Content[] = [];
  let end = 0;
  for (const { 0: whole, 1: path, index } of text.matchAll(PATH)) {
    const title = titles[path];
    if (title === undefined) continue;
    parts.push(
      { type: "text", value: text.slice(end, index) },
      {
        type: "element",
        tagName: "a",
        properties: { href: `/knowledge/${path}` },
        children: [{ type: "text", value: title }],
      },
    );
    end = index + whole.length;
  }
  return [...parts, { type: "text", value: text.slice(end) }];
}

function linkNode(node: Content, titles: DocumentTitles): Content[] {
  if (node.type === "text") return linkText(node.value, titles);
  if (node.type !== "element" || ["a", "pre"].includes(node.tagName)) {
    return [node];
  }
  if (node.tagName === "code") {
    // Inline code that is a path and nothing else; other code stays as it is.
    const [text] = node.children;
    if (text?.type !== "text") return [node];
    const [before, link, after] = linkText(text.value, titles);
    const only =
      link !== undefined &&
      [before, after].every((part) => part.type === "text" && !part.value);
    return [only ? link : node];
  }
  return [{ ...node, children: linkAll(node.children, titles) }];
}

const linkAll = (nodes: Content[], titles: DocumentTitles) =>
  nodes.flatMap((node) => linkNode(node, titles));

/**
 * A rehype plugin that turns each document's path in a reply into a link to
 * its page. Code blocks and links stay as they are.
 */
export function linkSources(titles: DocumentTitles) {
  return (tree: { children: Content[] }) => {
    tree.children = linkAll(tree.children, titles);
  };
}
