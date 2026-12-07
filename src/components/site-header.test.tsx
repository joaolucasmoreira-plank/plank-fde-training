import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";

import { SiteHeader } from "@/components/site-header";

test("SiteHeader links home, to requests, policies and the admin area", () => {
  const markup = renderToStaticMarkup(<SiteHeader />);

  expect(markup).toContain("WorkBot");
  expect(markup).toContain('href="/"');
  expect(markup).toMatch(/href="\/requests"[^>]*>Requests</);
  expect(markup).toMatch(/href="\/policies"[^>]*>Policies</);
  expect(markup).toMatch(/href="\/admin"[^>]*>Admin</);
  expect(markup.indexOf('href="/requests"')).toBeLessThan(
    markup.indexOf('href="/policies"'),
  );
  expect(markup.indexOf('href="/policies"')).toBeLessThan(
    markup.indexOf('href="/admin"'),
  );
  expect(markup).not.toContain("Settings");
});
