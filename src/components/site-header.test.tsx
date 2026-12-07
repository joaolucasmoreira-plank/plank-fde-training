import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";

import { SiteHeader } from "@/components/site-header";

test("SiteHeader links home, to requests and to settings", () => {
  const markup = renderToStaticMarkup(<SiteHeader />);

  expect(markup).toContain("WorkBot");
  expect(markup).toContain('href="/"');
  expect(markup).toContain('href="/requests"');
  expect(markup).toContain('href="/settings"');
  expect(markup.indexOf('href="/requests"')).toBeLessThan(
    markup.indexOf('href="/settings"'),
  );
});
