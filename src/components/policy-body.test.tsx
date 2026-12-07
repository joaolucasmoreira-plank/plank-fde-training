import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";

import { PolicyBody } from "./policy-body";

const render = (markdown: string) =>
  renderToStaticMarkup(<PolicyBody markdown={markdown} />);

test("renders headings, paragraphs, lists and bold text", () => {
  const markup = render(
    "Intro.\n\n## Limits\n\n- **SEV1:** down\n- Two\n\n### Steps\n\n1. First",
  );

  expect(markup).toContain("<p>Intro.</p>");
  expect(markup).toMatch(/<h2[^>]*>Limits<\/h2>/);
  expect(markup).toMatch(/<ul[^>]*>\s*<li[^>]*><strong[^>]*>SEV1:<\/strong>/);
  expect(markup).toMatch(/<h3[^>]*>Steps<\/h3>/);
  expect(markup).toMatch(/<ol[^>]*>\s*<li[^>]*>First<\/li>\s*<\/ol>/);
});

test("shows a # heading as a section heading, below the page title", () => {
  expect(render("# Scope")).toMatch(/<h2[^>]*>Scope<\/h2>/);
});

test("drops raw HTML and unsafe links", () => {
  const markup = render(
    '<script>alert(1)</script>\n\n<img src=x onerror="alert(1)">\n\n[click](javascript:alert(1))',
  );

  expect(markup).not.toContain("<script");
  expect(markup).not.toContain("<img");
  expect(markup).not.toContain("javascript:");
  expect(markup).toContain(">click</a>");
});
