import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import Home from "./page";

describe("the landing page", () => {
  const html = renderToStaticMarkup(<Home />);

  it("says what WorkBot is in one sentence", () => {
    expect(html).toMatch(
      /<h1[^>]*>WorkBot runs the repetitive work between your people and systems, from the first request to the final handoff\.<\/h1>/,
    );
  });

  it("lists 3 capabilities", () => {
    expect(html.match(/<li[^>]*>/g)).toHaveLength(3);
    expect(html.match(/<h3[^>]*>/g)).toHaveLength(3);
  });
});
