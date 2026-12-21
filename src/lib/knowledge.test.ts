import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  chunksOf,
  chunkText,
  getDocument,
  grep,
  headingsOf,
  listDocuments,
  loadKnowledge,
  MAX_GREP_LINES,
  owners,
  parseDocument,
  sections,
  validateDocuments,
  type KnowledgeDocument,
} from "./knowledge";

const source = (
  title: string,
  headings = [
    "Booking business travel early",
    "Booking hotels near the office",
  ],
) => `---
title: ${title}
owner: Operations
updated: 2026-08-12
summary: How to book work travel.
---

Book through the portal.
${headings.map((heading) => `\n## ${heading}\n\nSome text.\n`).join("")}`;

const doc = (
  slug: string,
  title: string,
  headings?: string[],
  section: (typeof sections)[number] = "manuals",
): KnowledgeDocument => parseDocument(section, slug, source(title, headings));

describe("the knowledge base", () => {
  const documents = loadKnowledge();

  it("holds 52 documents: 8 policies and 11 in each other section", () => {
    expect(documents).toHaveLength(52);
    const counts = Object.fromEntries(
      sections.map((section) => [
        section,
        documents.filter((document) => document.section === section).length,
      ]),
    );
    expect(counts).toEqual({
      policies: 8,
      manuals: 11,
      it: 11,
      faq: 11,
      people: 11,
    });
  });

  it("has valid front matter and 2 to 5 headings in every document, sorted by title", () => {
    const titles = documents.map((document) => document.title);
    expect(titles).toEqual([...titles].sort((a, b) => a.localeCompare(b)));
    for (const document of documents) {
      expect(owners).toContain(document.owner);
      const headings = headingsOf(document.body).length;
      expect(headings).toBeGreaterThanOrEqual(2);
      expect(headings).toBeLessThanOrEqual(5);
    }
  });

  it("asks a question in every FAQ heading", () => {
    for (const document of documents.filter((d) => d.section === "faq")) {
      for (const heading of headingsOf(document.body)) {
        expect(heading, `${document.slug}: ${heading}`).toMatch(/\?$/);
      }
    }
  });
});

describe("headingsOf", () => {
  it("skips ## lines inside fenced code blocks", () => {
    expect(
      headingsOf(
        "## Before the code block\n\n```sh\n## not a heading\n```\n\n## After the code block",
      ),
    ).toEqual(["Before the code block", "After the code block"]);
  });

  it("drops closing hashes and reads headings indented up to 3 spaces", () => {
    expect(
      headingsOf(
        "   ## Indented heading here\n\n## Hotel bookings ##\n\n    ## Indented code, not a heading",
      ),
    ).toEqual(["Indented heading here", "Hotel bookings"]);
  });

  it("reads only ## headings, trimmed", () => {
    expect(
      headingsOf(
        "# Title\n\n## First real heading  \n\n### Sub\n\n## Second one here",
      ),
    ).toEqual(["First real heading", "Second one here"]);
  });
});

describe("parseDocument", () => {
  it("reads the front matter, the section and the body", () => {
    expect(doc("travel-booking", "Travel booking")).toEqual({
      section: "manuals",
      slug: "travel-booking",
      title: "Travel booking",
      owner: "Operations",
      updated: "2026-08-12",
      summary: "How to book work travel.",
      body: expect.stringMatching(/^Book through the portal\.\n\n## Booking/),
    });
  });

  it.each([
    ["an unknown owner", source("A").replace("Operations", "Marketing")],
    ["an invalid date", source("A").replace("2026-08-12", "12/08/2026")],
    ["a missing summary", source("A").replace(/summary: .*\n/, "")],
    ["an unknown key", source("A").replace("---\n\n", "draft: yes\n---\n\n")],
    ["no body", source("A").replace(/\n---\n[\s\S]*$/, "\n---\n")],
    ["one heading", source("A", ["Booking business travel early"])],
    [
      "six headings",
      source(
        "A",
        ["one", "two", "three", "four", "five", "six"].map(
          (n) => `Heading number ${n}`,
        ),
      ),
    ],
    [
      "a heading under 3 words",
      source("A", ["Booking business travel early", "Hotel bookings"]),
    ],
  ])("rejects a document with %s, naming the file", (_, text) => {
    expect(() => parseDocument("it", "laptop-setup", text)).toThrow(
      'Invalid document "it/laptop-setup.md"',
    );
  });

  it("says why a short heading fails", () => {
    expect(() =>
      parseDocument(
        "faq",
        "faq-travel",
        source("A", ["Booking business travel early", "Exceptions"]),
      ),
    ).toThrow('The heading "Exceptions" doesn\'t name its subject');
  });

  it("rejects a file name that isn't a slug", () => {
    expect(() => parseDocument("it", "Laptop Setup", source("A"))).toThrow(
      "lowercase words joined by hyphens",
    );
  });
});

describe("validateDocuments", () => {
  it("sorts the documents by title", () => {
    expect(
      validateDocuments([
        doc("b", "Booking", [
          "Booking flights for work",
          "Booking trains for work",
        ]),
        doc("a", "Annual leave", [
          "Annual leave you get",
          "Booking annual leave days",
        ]),
      ]).map(({ slug }) => slug),
    ).toEqual(["a", "b"]);
  });

  it("rejects the same slug in two sections, naming both files", () => {
    expect(() =>
      validateDocuments([
        doc("travel", "Travel booking", undefined, "policies"),
        doc(
          "travel",
          "Travel questions",
          ["Can I book business class?", "Who books my hotel room?"],
          "faq",
        ),
      ]),
    ).toThrow(
      'Invalid document "faq/travel.md": duplicate slug "travel", already in "policies/travel.md".',
    );
  });

  it("rejects the same title in two documents", () => {
    expect(() =>
      validateDocuments([
        doc("a", "Travel booking"),
        doc("b", "Travel booking", [
          "Booking flights for work",
          "Booking trains for work",
        ]),
      ]),
    ).toThrow(
      'Invalid document "manuals/b.md": duplicate title "Travel booking"',
    );
  });

  it("rejects a heading another document already has, ignoring case", () => {
    expect(() =>
      validateDocuments([
        doc("a", "Travel booking"),
        doc("b", "Hotels", [
          "Booking flights for work",
          "BOOKING HOTELS NEAR THE OFFICE",
        ]),
      ]),
    ).toThrow(
      'Invalid document "manuals/b.md": duplicate heading "BOOKING HOTELS NEAR THE OFFICE", already in "manuals/a.md".',
    );
  });

  it("rejects headings that differ only in accents or punctuation, since they'd share an anchor", () => {
    expect(() =>
      validateDocuments([
        doc("a", "Travel booking"),
        doc("b", "Hotels", [
          "Booking flights for work",
          "Booking hôtels: near the office",
        ]),
      ]),
    ).toThrow(
      'Invalid document "manuals/b.md": duplicate heading "Booking hôtels: near the office", already in "manuals/a.md".',
    );
  });

  it("rejects a heading with no letters or digits from a to z, since it'd have no anchor", () => {
    expect(() =>
      validateDocuments([
        doc("a", "Travel booking", [
          "如何 申请 退款",
          "Booking hotels near the office",
        ]),
      ]),
    ).toThrow(
      'Invalid document "manuals/a.md": the heading "如何 申请 退款" has no letters or digits from a to z, so it has no anchor to cat it by.',
    );
  });

  it("counts a heading's words without its closing hashes", () => {
    expect(() =>
      parseDocument(
        "faq",
        "faq-travel",
        source("A", ["Booking business travel early", "Hotel bookings ##"]),
      ),
    ).toThrow('The heading "Hotel bookings" doesn\'t name its subject');
  });

  it("catches a duplicate heading written with closing hashes or indented", () => {
    expect(() =>
      validateDocuments([
        doc("a", "Travel booking"),
        doc("b", "Hotels", [
          "Booking flights for work",
          "Booking hotels near the office ##",
        ]),
      ]),
    ).toThrow('duplicate heading "Booking hotels near the office"');
    const indented = source("Hotels", [
      "Booking flights for work",
      "Booking business travel early",
    ]).replace("## Booking business", "   ## Booking business");
    expect(() =>
      validateDocuments([
        doc("a", "Travel booking"),
        parseDocument("manuals", "b", indented),
      ]),
    ).toThrow('duplicate heading "Booking business travel early"');
  });

  it("rejects a heading repeated within one document", () => {
    expect(() =>
      validateDocuments([
        doc("a", "Travel booking", [
          "Booking flights for work",
          "Booking flights for work",
        ]),
      ]),
    ).toThrow('duplicate heading "Booking flights for work"');
  });
});

describe("loadKnowledge", () => {
  let root = "";
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  // A knowledge folder with its rules, the 5 sections and one document.
  const folder = (extra: (root: string) => void) => {
    root = mkdtempSync(path.join(tmpdir(), "knowledge-"));
    writeFileSync(path.join(root, "AGENTS.md"), "# Knowledge base\n");
    writeFileSync(path.join(root, "CLAUDE.md"), "@AGENTS.md\n");
    for (const section of sections) mkdirSync(path.join(root, section));
    writeFileSync(path.join(root, "it", "vpn.md"), source("VPN access"));
    writeFileSync(path.join(root, "it", ".DS_Store"), "");
    extra(root);
    return root;
  };

  it("reads every section, skipping hidden files", () => {
    expect(loadKnowledge(folder(() => {})).map(({ slug }) => slug)).toEqual([
      "vpn",
    ]);
  });

  it("rejects a folder that isn't one of the 5 sections", () => {
    const root = folder((root) => mkdirSync(path.join(root, "legal")));
    expect(() => loadKnowledge(root)).toThrow("it must hold only");
  });

  it("rejects a file that isn't Markdown, naming it", () => {
    const root = folder((root) =>
      writeFileSync(path.join(root, "faq", "notes.txt"), ""),
    );
    expect(() => loadKnowledge(root)).toThrow(
      'Invalid document "faq/notes.txt": a section holds only .md files.',
    );
  });
});

describe("listDocuments and getDocument", () => {
  it("lists every document with its path and no body", () => {
    const listed = listDocuments();
    expect(listed).toHaveLength(52);
    const vpn = listed.find((d) => d.slug === "vpn-access");
    expect(vpn).toMatchObject({ path: "it/vpn-access", section: "it" });
    expect(vpn).not.toHaveProperty("body");
  });

  it("reads a document by its path, or null", () => {
    expect(getDocument("it/vpn-access")).toMatchObject({
      path: "it/vpn-access",
      slug: "vpn-access",
      body: expect.stringContaining("## "),
    });
    expect(getDocument("faq/vpn-access")).toBeNull();
    expect(getDocument("vpn-access")).toBeNull();
  });
});

describe("chunksOf", () => {
  it("splits a document into its opening and one chunk per ## heading", () => {
    const document = doc("travel-booking", "Travel booking");
    expect(chunksOf(document)).toEqual([
      {
        path: "manuals/travel-booking",
        position: 0,
        section: "manuals",
        slug: "travel-booking",
        title: "Travel booking",
        heading: null,
        text: "Book through the portal.",
      },
      expect.objectContaining({
        position: 1,
        heading: "Booking business travel early",
        text: "Some text.",
      }),
      expect.objectContaining({
        position: 2,
        heading: "Booking hotels near the office",
        text: "Some text.",
      }),
    ]);
  });

  it("skips an empty opening", () => {
    const document = {
      ...doc("a", "Travel booking"),
      body: "## Booking business travel early\n\nText one.\n\n## Booking hotels near the office\n\nText two.",
    };
    expect(chunksOf(document).map((c) => [c.position, c.heading])).toEqual([
      [0, "Booking business travel early"],
      [1, "Booking hotels near the office"],
    ]);
  });

  it("keeps ### headings and code blocks inside their ## chunk", () => {
    const document = {
      ...doc("a", "Travel booking"),
      body: "Opening.\n\n## Booking business travel early\n\n### Flights\n\n```sh\n## not a heading\n```\n\n## Booking hotels near the office ##\n\nText.",
    };
    const chunks = chunksOf(document);
    expect(chunks.map((c) => c.heading)).toEqual([
      null,
      "Booking business travel early",
      "Booking hotels near the office",
    ]);
    expect(chunks[1].text).toBe("### Flights\n\n```sh\n## not a heading\n```");
  });

  it("gives every real document's headings a chunk each, plus its opening", () => {
    for (const document of loadKnowledge()) {
      const chunks = chunksOf(document);
      expect(chunks.map((c) => c.heading)).toEqual([
        null,
        ...headingsOf(document.body),
      ]);
      expect(chunks.every((c) => c.text !== "")).toBe(true);
    }
  });

  it("embeds a chunk with its title and heading", () => {
    const [opening, first] = chunksOf(doc("a", "Travel booking"));
    expect(chunkText(opening)).toBe(
      "Travel booking\n\nBook through the portal.",
    );
    expect(chunkText(first)).toBe(
      "Travel booking\n\nBooking business travel early\n\nSome text.",
    );
  });
});

describe("grep", () => {
  let root = "";
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const folder = (files: Record<string, string>) => {
    root = mkdtempSync(path.join(tmpdir(), "knowledge-"));
    for (const section of sections) mkdirSync(path.join(root, section));
    for (const [file, text] of Object.entries(files)) {
      writeFileSync(path.join(root, file), text);
    }
    return root;
  };

  it("finds the pattern as plain text in any case, front matter included, with line numbers", () => {
    const root = folder({
      "it/vpn.md": source("VPN access"),
      "faq/travel.md": source("Travel (2026)"),
    });
    expect(grep("travel (2026", undefined, { root })).toEqual({
      matches: [{ path: "faq/travel", line: 2, text: "title: Travel (2026)" }],
      truncated: false,
    });
    expect(grep("BOOK THROUGH", undefined, { root }).matches).toEqual([
      {
        path: "faq/travel",
        line: 8,
        text: "Book through the portal.",
        heading: null,
      },
      {
        path: "it/vpn",
        line: 8,
        text: "Book through the portal.",
        heading: null,
      },
    ]);
  });

  it("keeps only one section's lines with an anchor, before counting them against the cap", () => {
    const early = Array.from({ length: 60 }, () => "Some text.").join("\n");
    const root = folder({
      "it/vpn.md": source("VPN access").replace(
        "Book through the portal.",
        early,
      ),
    });
    const { matches, truncated } = grep("some text", "it/vpn", {
      root,
      anchor: "booking-hotels-near-the-office",
    });
    expect(truncated).toBe(false);
    expect(matches).toEqual([
      expect.objectContaining({ heading: "Booking hotels near the office" }),
    ]);
  });

  it("gives each line in the body the heading it sits under", () => {
    const root = folder({ "it/vpn.md": source("VPN access") });
    expect(grep("some text", "it/vpn", { root }).matches).toEqual([
      {
        path: "it/vpn",
        line: 12,
        text: "Some text.",
        heading: "Booking business travel early",
      },
      {
        path: "it/vpn",
        line: 16,
        text: "Some text.",
        heading: "Booking hotels near the office",
      },
    ]);
  });

  it("searches only the allowed sections, and refuses a path outside them", () => {
    const root = folder({
      "it/vpn.md": source("VPN access"),
      "faq/travel.md": source("Travel"),
    });
    const only = ["faq"];
    expect(
      grep("portal", undefined, { root, only }).matches.map((m) => m.path),
    ).toEqual(["faq/travel"]);
    expect(() => grep("portal", "it", { root, only })).toThrow(
      'No document "it".',
    );
    expect(() => grep("portal", "it/vpn", { root, only })).toThrow(
      'No document "it/vpn".',
    );
  });

  it("searches one section or one document", () => {
    const root = folder({
      "it/vpn.md": source("VPN access"),
      "it/laptops.md": source("Laptops"),
      "faq/travel.md": source("Travel"),
    });
    expect(grep("portal", "it", { root }).matches.map((m) => m.path)).toEqual([
      "it/laptops",
      "it/vpn",
    ]);
    expect(
      grep("portal", "it/vpn", { root }).matches.map((m) => m.path),
    ).toEqual(["it/vpn"]);
  });

  it(`returns at most ${MAX_GREP_LINES} lines, saying there were more`, () => {
    const lines = Array.from({ length: 60 }, (_, i) => `vpn line ${i}`);
    const root = folder({
      "it/vpn.md": source("VPN access") + lines.join("\n"),
    });
    const { matches, truncated } = grep("vpn line", undefined, { root });
    expect(matches).toHaveLength(MAX_GREP_LINES);
    expect(truncated).toBe(true);
  });

  it.each([
    ["legal", "Unknown path"],
    ["it/../faq", "Unknown path"],
    ["it/vpn/x", "Unknown path"],
    ["it/VPN", "Unknown path"],
    ["it/missing", 'No document "it/missing"'],
  ])("rejects the path %s", (scope, message) => {
    const root = folder({ "it/vpn.md": source("VPN access") });
    expect(() => grep("portal", scope, { root })).toThrow(message);
  });

  it("rejects an empty pattern, or one over 200 characters", () => {
    expect(() => grep("  ")).toThrow("The pattern is empty.");
    expect(() => grep("x".repeat(201))).toThrow(
      "The pattern is 201 characters; the most is 200.",
    );
  });

  it("searches the real knowledge base by default", () => {
    const { matches } = grep("vpn", "it/vpn-access");
    expect(matches.length).toBeGreaterThan(0);
    expect(matches[0]).toMatchObject({ path: "it/vpn-access", line: 2 });
  });
});
