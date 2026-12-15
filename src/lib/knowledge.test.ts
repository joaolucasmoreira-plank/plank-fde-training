import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  headingsOf,
  loadKnowledge,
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

  // A knowledge folder with CLAUDE.md, the 5 sections and one document.
  const folder = (extra: (root: string) => void) => {
    root = mkdtempSync(path.join(tmpdir(), "knowledge-"));
    writeFileSync(path.join(root, "CLAUDE.md"), "# Knowledge base\n");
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
