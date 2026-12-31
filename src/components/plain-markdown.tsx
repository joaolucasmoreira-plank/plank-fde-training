import { type ComponentProps } from "react";
import Markdown, { type Components, type ExtraProps } from "react-markdown";

import { CodeBlock } from "@/components/code-block";
import { type DocumentTitles, linkSources } from "@/lib/source-links";

/** Drops the syntax-tree `node` react-markdown passes, so it isn't rendered as an attribute. */
function domProps<P extends ExtraProps>(props: P): Omit<P, "node"> {
  const { node, ...rest } = props;
  void node;
  return rest;
}

/** The most characters shown of what follows an address's host. */
const longestRest = 60;

/**
 * Stands in for WorkBot's own origin, so a relative link resolves as the
 * browser would: `/policies` stays here, `//evil.example` leaves.
 */
const ownOrigin = "https://workbot.invalid";

/**
 * What to show beside a link: its host, or its address when it has more. The
 * host always shows whole, and a user name before it, which can pass for
 * one, never does.
 */
function destination(href: string | undefined, text: string): string | null {
  if (!href) return null;
  let url: URL;
  try {
    url = new URL(href, ownOrigin);
  } catch {
    return null; // an address the browser can't resolve leads nowhere
  }
  if (url.origin === ownOrigin) return null; // a link to WorkBot's own pages
  if ((text === href || text === url.href) && !url.username) return null;
  if (!url.search && !url.hash) return url.host;
  const site = url.host ? `${url.protocol}//${url.host}` : url.protocol;
  const rest = `${url.pathname}${url.search}${url.hash}`;
  return rest.length > longestRest
    ? `${site}${rest.slice(0, longestRest)}…`
    : `${site}${rest}`;
}

/**
 * Whether a link leads to WorkBot's own pages or to exactly one of
 * `addresses`. A #fragment added to one doesn't pass: the page's scripts can
 * read it. Markdown escapes a few characters an address may hold as they are.
 */
function leadsTo(addresses: readonly string[], href: unknown): boolean {
  // `https:evil.example` is a path on a page served over https, and another
  // site on one served over http, so an own page has to be ours on both.
  const overHttp = ownOrigin.replace("https:", "http:");
  if (
    typeof href !== "string" ||
    !URL.canParse(href, ownOrigin) ||
    !URL.canParse(href, overHttp)
  ) {
    return false;
  }
  const url = new URL(href, ownOrigin);
  return (
    (url.origin === ownOrigin && new URL(href, overHttp).origin === overHttp) ||
    addresses.some(
      (address) =>
        address.replace(/[[\]\\^`{|}]/g, encodeURIComponent) === url.href,
    )
  );
}

function Link({ children, href, ...props }: ComponentProps<"a">) {
  const text = typeof children === "string" ? children : "";
  const shown = destination(href, text);
  return (
    <>
      <a
        className="font-medium underline underline-offset-4"
        target="_blank"
        rel="noopener noreferrer"
        href={href}
        {...props}
      >
        {children}
      </a>
      {shown && <span className="text-muted-foreground"> ({shown})</span>}
    </>
  );
}

const components: Components = {
  // A reply can carry instructions from a page a tool read; an image would
  // load as soon as it renders, sending whatever its URL holds to that host.
  img: () => null,
  pre: (props) => <CodeBlock {...domProps(props)} />,
  code: ({ className, ...props }) => (
    <code
      // Inline code gets a chip; code inside a block (class "hljs ...") is
      // styled by its <pre>.
      className={
        className ?? "rounded bg-muted px-1 py-0.5 font-mono text-[0.85em]"
      }
      {...domProps(props)}
    />
  ),
  h1: (props) => (
    <h3 className="text-base font-semibold" {...domProps(props)} />
  ),
  h2: (props) => (
    <h3 className="text-base font-semibold" {...domProps(props)} />
  ),
  h3: (props) => <h4 className="font-semibold" {...domProps(props)} />,
  ul: (props) => (
    <ul
      className="flex list-disc flex-col gap-1 pl-5 marker:text-muted-foreground"
      {...domProps(props)}
    />
  ),
  ol: (props) => (
    <ol
      className="flex list-decimal flex-col gap-1 pl-5 marker:text-muted-foreground"
      {...domProps(props)}
    />
  ),
  strong: (props) => <strong className="font-semibold" {...domProps(props)} />,
  a: (props) => <Link {...domProps(props)} />,
};

/**
 * A model's reply as Markdown, with no highlighting: fenced code shows plain,
 * with its Copy button. Raw HTML in the reply is dropped, not rendered, and
 * react-markdown drops unsafe link URLs such as `javascript:`. With `linksTo`,
 * only links to those addresses, or to WorkBot's own pages, stay links: any
 * other shows as its text. With `titles`, the path of each document in it shows
 * as a link to the document's page.
 */
export function PlainMarkdown({
  text,
  linksTo,
  titles = {},
  rehypePlugins = [],
}: {
  text: string;
  linksTo?: readonly string[];
  titles?: DocumentTitles;
  rehypePlugins?: NonNullable<ComponentProps<typeof Markdown>["rehypePlugins"]>;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-3 text-sm leading-6 break-words">
      <Markdown
        components={components}
        rehypePlugins={[[linkSources, titles], ...rehypePlugins]}
        allowElement={({ tagName, properties }) =>
          tagName !== "a" ||
          linksTo === undefined ||
          leadsTo(linksTo, properties.href)
        }
        unwrapDisallowed
        skipHtml
      >
        {text}
      </Markdown>
    </div>
  );
}
