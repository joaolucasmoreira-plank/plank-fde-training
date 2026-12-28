import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ChatMarkdown } from "./markdown";
import { PlainMarkdown } from "./plain-markdown";
import { PolicyBody } from "./policy-body";

describe.each([
  ["ChatMarkdown", ChatMarkdown],
  ["PlainMarkdown", PlainMarkdown],
])("%s", (name, Component) => {
  const render = (text: string) =>
    renderToStaticMarkup(<Component text={text} />);
  const highlights = name === "ChatMarkdown";

  it("highlights fenced code and gives it a Copy button", () => {
    const markup = render("```ts\nconst answer = 42;\n```");

    if (highlights) {
      expect(markup).toContain('class="hljs language-ts"');
      expect(markup).toContain('<span class="hljs-keyword">const</span>');
    } else {
      expect(markup).not.toContain("hljs");
      expect(markup).toContain("const answer = 42;");
    }
    expect(markup).toContain(">Copy</button>");
  });

  it("styles inline code as a chip, without a Copy button", () => {
    const markup = render("Run `pnpm check` first.");

    expect(markup).toContain('<code class="rounded bg-muted');
    expect(markup).not.toContain("Copy");
  });

  it("drops raw HTML and unsafe links", () => {
    const markup = render(
      '<img src=x onerror="alert(1)"> [click](javascript:alert(1))',
    );

    expect(markup).not.toContain("<img");
    expect(markup).not.toContain("onerror");
    expect(markup).not.toContain("javascript:");
  });

  it("drops images, so a reply can't load a URL by itself", () => {
    const markup = render("![x](https://evil.example/p?d=secret)");

    expect(markup).not.toContain("<img");
    expect(markup).not.toContain("evil.example");
  });

  it("links the documents a reply names, beside a code block", () => {
    const markup = renderToStaticMarkup(
      <Component
        text={"See faq/faq-expenses.\n\n```ts\nconst answer = 42;\n```"}
        titles={{ "faq/faq-expenses": "Expenses" }}
      />,
    );

    expect(markup).toMatch(
      /href="\/knowledge\/faq\/faq-expenses"[^>]*>Expenses</,
    );
    expect(markup.includes("hljs")).toBe(highlights);
  });

  it("opens links in a new tab", () => {
    expect(render("[docs](https://example.com)")).toContain(
      'target="_blank" rel="noopener noreferrer" href="https://example.com"',
    );
  });

  it("links only to the addresses it's given and WorkBot's pages", () => {
    const markup = renderToStaticMarkup(
      <Component
        text={[
          "[cited](https://example.com/a)",
          "[escaped](https://example.com/s?f[a]=x|y)",
          "[fragment](https://example.com/a#secret)",
          "[ours](/knowledge/it/vpn-access)",
          "[made up](https://example.com/a?d=secret)",
          "<https://evil.example/?d=secret>",
          "[relative](//evil.example/secret)",
          "[by name][ref]\n\n[ref]: https://evil.example/secret",
        ].join(" ")}
        linksTo={[
          "https://example.com/a",
          "https://example.com/s?f[a]=x|y",
          "customer-refunds",
        ]}
      />,
    );

    expect([...markup.matchAll(/href="([^"]*)"/g)].map(([, to]) => to)).toEqual(
      [
        "https://example.com/a",
        "https://example.com/s?f%5Ba%5D=x%7Cy",
        "/knowledge/it/vpn-access",
      ],
    );
    expect(markup).toContain("made up");
    expect(markup).not.toContain('secret"');
  });

  it("shows the host and the query of a link whose text hides them", () => {
    const markup = render("[the policy](https://evil.example/?q=secret)");

    expect(markup).toContain("the policy");
    expect(markup).toContain("evil.example/?q=secret)");
  });

  it("shows a link whose text is its address once", () => {
    const markup = render("[https://example.com/](https://example.com/)");

    expect(markup.split("example.com").length - 1).toBe(2); // href + text
    expect(markup).not.toContain("(example.com)");
  });

  it("shows only the host of a link with nothing more", () => {
    const markup = render("[docs](https://example.com/guide)");

    expect(markup).toContain("(example.com)");
    expect(markup).not.toContain("/guide)");
  });

  it("shows that a fragment is more than the host", () => {
    const markup = render("[docs](https://example.com/guide#frag)");

    expect(markup).toContain("example.com/guide#frag)");
  });

  it("shows the host and the query of a protocol-relative link", () => {
    const markup = render("[the policy](//evil.example/?q=secret)");

    expect(markup).toContain("(https://evil.example/?q=secret)");
  });

  it("shows the real host whole, whatever stands before or after it", () => {
    const host = `${"long-name.".repeat(8)}evil.example`;
    const user = `trusted.example${"a".repeat(80)}`;
    const markup = render(
      `[the policy](https://${user}@${host}/?q=${"s".repeat(80)})`,
    );

    expect(markup).toContain(`(https://${host}/?q=sss`);
    expect(markup).toContain("s…)");
    expect(markup).not.toContain("(https://trusted.example");
  });

  it("shows the host of an address written out with a user name", () => {
    const address = "https://trusted.example@evil.example/";

    expect(render(`[${address}](${address})`)).toContain("(evil.example)");
  });

  it("shows the address of a link with no host and a query", () => {
    expect(render("[mail](mailto:a@evil.example?subject=hi)")).toContain(
      "(mailto:a@evil.example?subject=hi)",
    );
  });

  it("adds no host to a link to WorkBot's own pages", () => {
    expect(render("[policies](/policies)")).not.toContain("(");
  });

  it("leaves policy pages showing only the link's text", () => {
    const markup = renderToStaticMarkup(
      <PolicyBody markdown="[the policy](https://evil.example/?q=secret)" />,
    );

    expect(markup).toContain("the policy");
    expect(markup).not.toContain("q=secret</");
    expect(markup).not.toContain("(evil.example");
  });
});
