import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { PlainMarkdown } from "@/components/plain-markdown";

const titles = {
  "faq/faq-expenses": "Expenses: common questions",
  "policies/remote-work": "Remote work",
};

/** The reply as the chat shows it, with each link as `[text](href)` and no other tag. */
const show = (text: string) =>
  renderToStaticMarkup(<PlainMarkdown text={text} titles={titles} />)
    .replace(/<a [^>]*href="([^"]*)"[^>]*>(.*?)<\/a>/g, "[$2]($1)")
    .replace(/<[^>]+>/g, "")
    .trim();

const expenses = "[Expenses: common questions](/knowledge/faq/faq-expenses)";
const remote = "[Remote work](/knowledge/policies/remote-work)";

describe("linkSources", () => {
  it.each([
    ["a path", "Source: faq/faq-expenses", `Source: ${expenses}`],
    ["a path with a section", "faq/faq-expenses#how-long-do-i-have", expenses],
    ["a path as its section arrives", "faq/faq-expenses#", expenses],
    ["a path as a file", "/faq/faq-expenses.md", expenses],
    ["a path before a full stop", "See faq/faq-expenses.", `See ${expenses}.`],
    [
      "a path in backticks",
      "See `faq/faq-expenses#limits`.",
      `See ${expenses}.`,
    ],
    ["a path in bold", "**faq/faq-expenses**", expenses],
    [
      "two paths in brackets",
      "Yes (faq/faq-expenses, policies/remote-work).",
      `Yes (${expenses}, ${remote}).`,
    ],
    ["a path in a list", "- policies/remote-work", remote],
  ])("links %s", (_what, text, shown) => {
    expect(show(text)).toBe(shown);
  });

  it.each([
    ["an unknown document", "policies/pets"],
    ["a longer path", "policies/remote-work-abroad"],
    ["a path inside another", "content/faq/faq-expenses"],
    ["a web address", "https://example.com/faq/faq-expenses"],
    [
      "a path in an address's query",
      "https://example.com/?to=faq/faq-expenses",
    ],
    ["another kind of file", "faq/faq-expenses.pdf"],
    ["other inline code", "cat faq/faq-expenses"],
  ])("leaves %s as it is", (what, text) => {
    const reply = what === "other inline code" ? `\`${text}\`` : text;

    expect(show(reply)).toBe(text);
  });

  it("leaves a code block as it is", () => {
    expect(show("```\nfaq/faq-expenses\n```")).not.toContain("/knowledge/");
  });

  it("leaves the reply's own links as they are", () => {
    expect(show("[faq/faq-expenses](https://example.com)")).toContain(
      "[faq/faq-expenses](https://example.com)",
    );
  });

  it("links nothing without documents", () => {
    expect(
      renderToStaticMarkup(<PlainMarkdown text="faq/faq-expenses" />),
    ).not.toContain("<a ");
  });
});
