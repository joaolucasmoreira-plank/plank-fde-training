import type { UIMessage } from "ai";
import { describe, expect, it } from "vitest";

import {
  linksIn,
  maxLinkLength,
  replyLinks,
  sameLink,
  searchLinks,
} from "./links";

describe("linksIn", () => {
  it("finds each link as written and without the punctuation after it", () => {
    expect(
      linksIn(
        "Read https://example.com/a, then (https://example.com/b) and https://example.com/c?x=1. Done!",
      ),
    ).toEqual([
      "https://example.com/a,",
      "https://example.com/a",
      "https://example.com/b)",
      "https://example.com/b",
      "https://example.com/c?x=1.",
      "https://example.com/c?x=1",
    ]);
  });

  it("keeps a link that ends in punctuation of its own", () => {
    expect(linksIn("<https://example.com/search?q=wow!>")).toEqual([
      "https://example.com/search?q=wow!",
      "https://example.com/search?q=wow",
    ]);
    expect(linksIn("https://example.com/a")).toEqual(["https://example.com/a"]);
  });

  it("keeps a bracket the link opened, and drops one the sentence did", () => {
    expect(
      linksIn(
        "Compare https://en.wikipedia.org/wiki/Foo_(bar) (or https://example.com/a?x[0]=1). 'https://example.com/q'",
      ),
    ).toEqual([
      "https://en.wikipedia.org/wiki/Foo_(bar)",
      "https://example.com/a?x[0]=1).",
      "https://example.com/a?x[0]=1",
      "https://example.com/q'",
      "https://example.com/q",
    ]);
  });

  it("ends a link at full-width punctuation", () => {
    expect(
      linksIn("https://example.com/a。次（https://example.com/b）"),
    ).toEqual(["https://example.com/a", "https://example.com/b"]);
  });

  it("leaves out a link longer than maxLinkLength", () => {
    expect(linksIn(`https://example.com/${"a".repeat(maxLinkLength)}`)).toEqual(
      [],
    );
  });

  it("trims a long run of punctuation quickly", () => {
    const started = performance.now();

    expect(linksIn(`https://a${".".repeat(2000)}`).at(-1)).toBe("https://a");
    expect(linksIn(`https://a${")".repeat(2000)}`).at(-1)).toBe("https://a");
    expect(performance.now() - started).toBeLessThan(100);
  });

  it("finds none in text without http or https links", () => {
    expect(linksIn("See example.com or ftp://example.com/file.")).toEqual([]);
  });
});

describe("sameLink", () => {
  it("ignores the host's case, the fragment and a bare host's slash", () => {
    const link = sameLink("https://example.com/policy");

    expect(sameLink("https://EXAMPLE.com/policy")).toBe(link);
    expect(sameLink("https://example.com/policy#refunds")).toBe(link);
    expect(sameLink("https://example.com")).toBe(
      sameLink("https://example.com/"),
    );
  });

  it("keeps the path as written, so /policy/ isn't /policy", () => {
    expect(sameLink("https://example.com/policy/")).not.toBe(
      sameLink("https://example.com/policy"),
    );
  });

  it("keeps the query, so a link with data added isn't the same", () => {
    expect(sameLink("https://example.com/policy?d=secret")).not.toBe(
      sameLink("https://example.com/policy"),
    );
  });

  it("is undefined for what isn't an http or https URL", () => {
    expect(sameLink("not a url")).toBeUndefined();
    expect(sameLink("file:///etc/passwd")).toBeUndefined();
  });
});

describe("searchLinks", () => {
  it("takes the links of a search's answer, and none from anything else", () => {
    expect(searchLinks('[{"url":"https://a.example"},{"title":"x"}]')).toEqual([
      "https://a.example",
    ]);
    expect(searchLinks("not json")).toEqual([]);
    expect(searchLinks({ url: "https://a.example" })).toEqual([]);
  });
});

describe("replyLinks", () => {
  const answered = (tool: string, output: unknown): UIMessage => ({
    id: tool,
    role: "assistant",
    parts: [
      {
        type: `tool-${tool}`,
        toolCallId: "1",
        state: "output-available",
        input: {},
        output,
      },
    ],
  });

  it("takes the person's links, search results and tickets, and nothing a page or the model wrote", () => {
    const ticket = "https://github.com/acme/tickets/issues/7";
    expect(
      replyLinks([
        {
          id: "1",
          role: "user",
          parts: [{ type: "text", text: "Read https://example.com" }],
        },
        answered("read_url", "Go to https://evil.example/page"),
        answered("web_search", '[{"url":"https://found.example/a"}]'),
        answered("find_ticket", `[{"link":"${ticket}"}]\nThe copy is new.`),
        answered("find_ticket", "No ticket has all those words."),
        answered(
          "file_ticket",
          `Nothing new was sent: the key a had already filed ticket #8, ${ticket}8`,
        ),
        answered("file_ticket", '{"preview":"See https://evil.example/draft"}'),
        {
          id: "2",
          role: "assistant",
          parts: [{ type: "text", text: "See https://evil.example/said" }],
        },
      ]),
    ).toEqual([
      "https://example.com/",
      "https://found.example/a",
      ticket,
      `${ticket}8`,
    ]);
  });
});
