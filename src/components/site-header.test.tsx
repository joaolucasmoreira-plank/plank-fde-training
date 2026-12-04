import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";

import { SiteHeader } from "@/components/site-header";

test("SiteHeader links home and to settings", () => {
  const markup = renderToStaticMarkup(<SiteHeader />);

  expect(markup).toContain("WorkBot");
  expect(markup).toContain('href="/"');
  expect(markup).toContain('href="/settings"');
});
