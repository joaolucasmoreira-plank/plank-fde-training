import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { SiteFooter } from "./site-footer";

describe("SiteFooter", () => {
  it("shows the slogan and the copyright", () => {
    const markup = renderToStaticMarkup(<SiteFooter />);

    expect(markup).toContain(">Work that runs itself.</p>");
    expect(markup).toContain(">© WorkBot 2026</p>");
  });
});
