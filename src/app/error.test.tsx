import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import ErrorPage from "./error";

function render(error: unknown) {
  return renderToStaticMarkup(<ErrorPage error={error} retry={() => {}} />);
}

describe("the error page", () => {
  it("offers to try again or go home", () => {
    const markup = render(new Error("boom"));

    expect(markup).toContain("Something went wrong");
    expect(markup).toMatch(/<button[^>]*>Try again<\/button>/);
    expect(markup).toMatch(/<a[^>]*href="\/"[^>]*>Back to home<\/a>/);
  });

  it("shows a Server Component error's digest, and never its message", () => {
    const error = Object.assign(new Error("secret detail"), {
      digest: "123456789",
    });

    const markup = render(error);

    expect(markup).toContain("Reference: 123456789");
    expect(markup).not.toContain("secret detail");
  });

  it("shows no reference for a value that isn't an Error", () => {
    expect(render("boom")).not.toContain("Reference");
  });
});
