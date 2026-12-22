import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  anchorOf,
  customerSections,
  knowledgeTools,
  MAX_CAT_CHARACTERS,
} from "./knowledge-tools.ts";
import { EMBEDDING_DIMENSIONS, type Embedder } from "./embeddings.ts";
import {
  indexKnowledge,
  loadKnowledge,
  sections,
  type KnowledgeDocument,
} from "./knowledge.ts";
import { runTool, type Tool } from "./tool.ts";

// A made-up document, added to the real ones while `longDocument` is set.
const mocks = vi.hoisted(() => ({
  extra: undefined as unknown,
  findError: undefined as Error | undefined,
}));
vi.mock("./knowledge.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("./knowledge.ts")>();
  return {
    ...original,
    find: (...args: Parameters<typeof original.find>) => {
      if (mocks.findError !== undefined) return Promise.reject(mocks.findError);
      return original.find(...args);
    },
    loadKnowledge: (...args: Parameters<typeof original.loadKnowledge>) => [
      ...original.loadKnowledge(...args),
      ...(mocks.extra === undefined ? [] : [mocks.extra as KnowledgeDocument]),
    ],
  };
});

// The tools over the real knowledge base, indexed without embeddings, so
// find matches words. (knowledge-search.test.ts checks that the first find
// builds the index itself.) Building it takes a while when every test file
// runs at once, hence the longer timeout.
beforeAll(() => indexKnowledge().then(() => undefined), 30_000);

const toolsBy = (tools: Tool[]) =>
  Object.fromEntries(tools.map((tool) => [tool.name, tool]));

const employee = toolsBy(knowledgeTools(undefined, { embedder: undefined }));
const customer = toolsBy(
  knowledgeTools(customerSections, { embedder: undefined }),
);

const notFound = (path: string) =>
  `There is no document at "${path}". Call ls to see what there is, or find to search.`;

const refunds = "policies/customer-refunds";
const damaged = `${refunds}#refunds-for-damaged-and-missing-items`;

describe("anchorOf", () => {
  it("turns a heading into lowercase words joined by hyphens", () => {
    expect(anchorOf("Refunds for damaged and missing items")).toBe(
      "refunds-for-damaged-and-missing-items",
    );
    expect(anchorOf("  Who's on call (24/7)?  ")).toBe("who-s-on-call-24-7");
    expect(anchorOf("Café hours")).toBe("cafe-hours");
  });

  it("calls the opening #introduction", () => {
    expect(anchorOf(null)).toBe("introduction");
  });
});

describe("find", () => {
  it("returns at most 10 chunks, one per line, with score, path#anchor, title and heading", async () => {
    const found: string[] = [];
    const tools = toolsBy(
      knowledgeTools(undefined, {
        embedder: undefined,
        onFound: (slug) => found.push(slug),
      }),
    );

    const output = await tools.find.run({
      query: "Can a support agent refund damaged items?",
    });
    const lines = output.split("\n");

    expect(lines.length).toBeGreaterThan(0);
    expect(lines.length).toBeLessThanOrEqual(10);
    for (const line of lines) {
      expect(line).toMatch(
        /^\d+(\.\d+)?  [a-z]+\/[a-z0-9-]+#[a-z0-9-]+  \(.+: .+\)$/,
      );
    }
    expect(output).toContain(
      `${damaged}  (Customer refunds: Refunds for damaged and missing items)`,
    );
    expect(found).toContain("customer-refunds");
  });

  it("never returns a chunk outside the allowed sections", async () => {
    const output = await customer.find.run({
      query: "How do I connect to the VPN from home?",
    });
    for (const line of output.split("\n")) {
      expect(line).toMatch(/^\d+(\.\d+)?  (faq|policies)\//);
    }
  });

  it("says it matched words when the index has no embeddings, without the index's counts", async () => {
    const embedder: Embedder = {
      model: "never",
      embed: vi.fn(async (texts: readonly string[]) =>
        texts.map(() => new Array(EMBEDDING_DIMENSIONS).fill(0.1)),
      ),
    };
    const { find } = toolsBy(knowledgeTools(customerSections, { embedder }));
    const output = await find.run({ query: "refund a damaged order" });
    expect(output).toMatch(
      /\n\n\(This search matched words, not meanings\.\)$/,
    );
    expect(output).not.toMatch(/chunks|knowledge:index/);
    expect(embedder.embed).not.toHaveBeenCalled();
  });

  it("says when nothing matches", async () => {
    expect(await employee.find.run({ query: "zzqx" })).toBe(
      "Nothing in the knowledge base matches. Try other words, or call ls to browse it.",
    );
  });

  it("answers a generic message when the search throws, and logs only the reason", async () => {
    mocks.findError = new Error("connect ECONNREFUSED db.internal:5432");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const question = "Can a support agent refund damaged items?";
      const call = await runTool(knowledgeTools(), "find", { query: question });

      expect(call.failed).toBe(true);
      expect(call.result).toBe(
        "Search isn't available right now. Try ls or grep.",
      );
      expect(JSON.stringify(call)).not.toContain("db.internal");
      const logged = log.mock.calls.flat().map(String);
      expect(logged.join("\n")).toContain(
        "connect ECONNREFUSED db.internal:5432",
      );
      expect(logged.every((line) => !line.includes("\n"))).toBe(true);
      for (const word of ["support", "agent", "refund", "damaged"]) {
        expect(logged.join(" ")).not.toContain(word);
      }
    } finally {
      mocks.findError = undefined;
      log.mockRestore();
    }
  });

  it("refuses an empty question", async () => {
    await expect(employee.find.run({ query: "  " })).rejects.toThrow(
      "Invalid input",
    );
  });
});

describe("ls", () => {
  it("lists every section at the root, with its documents", async () => {
    const counts = Object.fromEntries(
      sections.map((section) => [
        section,
        loadKnowledge().filter((d) => d.section === section).length,
      ]),
    );
    expect(await employee.ls.run({})).toBe(
      sections
        .map((section) => `${section}/  ${counts[section]} documents`)
        .join("\n"),
    );
  });

  it("lists only the customer sections for a customer", async () => {
    const output = await customer.ls.run({ path: "" });
    expect(output.split("\n").map((line) => line.split("/")[0])).toEqual([
      "faq",
      "policies",
    ]);
  });

  it("lists a section's documents with their titles and summaries", async () => {
    const lines = (await employee.ls.run({ path: "policies" })).split("\n");
    expect(lines).toHaveLength(8);
    expect(lines).toContain(
      `${refunds}  Customer refunds: What support agents can refund on their own, and what goes to the support lead.`,
    );
    expect(lines.every((line) => line.startsWith("policies/"))).toBe(true);
  });

  it("lists a document's anchors and headings", async () => {
    expect(await employee.ls.run({ path: `/${refunds}.md` })).toBe(
      [
        `${refunds}  Customer refunds`,
        `${refunds}#introduction  Introduction`,
        `${refunds}#refunds-support-agents-can-approve  Refunds support agents can approve`,
        `${refunds}#refunds-that-need-the-support-lead  Refunds that need the support lead`,
        `${damaged}  Refunds for damaged and missing items`,
        `${refunds}#recording-a-refund-in-the-ticket  Recording a refund in the ticket`,
      ].join("\n"),
    );
  });
});

describe("cat", () => {
  it("reads a whole document, and tells onRead", async () => {
    const read: string[] = [];
    const tools = toolsBy(
      knowledgeTools(undefined, {
        embedder: undefined,
        onRead: (slug) => read.push(slug),
      }),
    );

    const output = await tools.cat.run({ path: refunds });

    expect(output).toMatch(
      /^# Customer refunds\nPath: policies\/customer-refunds\nOwner: Support\. Updated 2026-06-30\.\n\nCustomers can return/,
    );
    expect(output).toContain("## Recording a refund in the ticket");
    expect(read).toEqual(["customer-refunds"]);
  });

  it("reads one section by path#anchor, or by its heading as written", async () => {
    const output = await employee.cat.run({ path: damaged });
    expect(output).toMatch(
      /^# Customer refunds: Refunds for damaged and missing items\nPath: policies\/customer-refunds#refunds-for-damaged-and-missing-items\n/,
    );
    expect(output).not.toContain("## ");
    expect(
      await employee.cat.run({
        path: `${refunds}#Refunds for damaged and missing items`,
      }),
    ).toBe(output);
  });

  it("returns every real document whole", async () => {
    for (const document of loadKnowledge()) {
      const output = await employee.cat.run({
        path: `${document.section}/${document.slug}`,
      });
      expect(output).toContain(document.body.trim());
    }
  });

  describe("on a document over the limit", () => {
    const path = "policies/very-long-policy";
    const filler = "A sentence that fills the page. ".repeat(100);
    const body = `Opening words.\n\n## First part\n\n${filler}\n\n## Second part\n\n${filler}\n\n## Third part\n\n${filler}\n`;

    beforeAll(() => {
      mocks.extra = {
        section: "policies",
        slug: "very-long-policy",
        title: "A very long policy",
        owner: "Legal",
        updated: "2026-01-01",
        summary: "Too long to read at once.",
        body,
      };
    });
    afterAll(() => {
      mocks.extra = undefined;
    });

    it("is over the limit", () => {
      expect(body.length).toBeGreaterThan(MAX_CAT_CHARACTERS);
    });

    it("lists its sections and asks for one, without its body or onRead", async () => {
      const read: string[] = [];
      const tools = toolsBy(
        knowledgeTools(undefined, {
          embedder: undefined,
          onRead: (slug) => read.push(slug),
        }),
      );

      const output = await tools.cat.run({ path });

      expect(output).toContain("# A very long policy");
      for (const anchor of [
        "introduction",
        "first-part",
        "second-part",
        "third-part",
      ]) {
        expect(output).toContain(`${path}#${anchor}`);
      }
      expect(output).toMatch(/cat one of these sections/);
      expect(output).not.toContain("A sentence that fills the page");
      expect(output).not.toContain("Opening words");
      expect(read).toEqual([]);
    });

    it("returns a section, and tells onRead", async () => {
      const read: string[] = [];
      const tools = toolsBy(
        knowledgeTools(undefined, {
          embedder: undefined,
          onRead: (slug) => read.push(slug),
        }),
      );

      const output = await tools.cat.run({ path: `${path}#second-part` });

      expect(output).toContain("A sentence that fills the page.");
      expect(read).toEqual(["very-long-policy"]);
    });
  });

  it("names a document's anchors when the anchor is wrong", async () => {
    await expect(employee.cat.run({ path: `${refunds}#nope` })).rejects.toThrow(
      `There is no #nope in ${refunds}. Its anchors are: #introduction, #refunds-support-agents-can-approve,`,
    );
  });
});

describe("grep", () => {
  it("finds a pattern across the knowledge base, each line with its path#anchor", async () => {
    const output = await employee.grep.run({ pattern: "VPN" });
    expect(output).toContain("it/vpn-access: title: VPN access");
    expect(output).toMatch(/^it\/vpn-access#[a-z0-9-]+: .*VPN/im);
  });

  it("finds a pattern in one document, or one of its sections", async () => {
    const lines = (
      await employee.grep.run({ pattern: "refund", path: refunds })
    ).split("\n");
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.every((line) => line.startsWith(refunds))).toBe(true);

    const section = (
      await employee.grep.run({ pattern: "refund", path: damaged })
    ).split("\n");
    expect(section.every((line) => line.startsWith(`${damaged}: `))).toBe(true);
  });

  it("caps the lines it returns, and says so", async () => {
    const output = await employee.grep.run({ pattern: "the" });
    const [lines, note] = output.split("\n\n");
    expect(lines.split("\n")).toHaveLength(50);
    expect(note).toBe(
      "(Only the first 50 lines. Search one section or document, or use more words.)",
    );
  });

  it("says when no line holds the pattern", async () => {
    expect(await employee.grep.run({ pattern: "zzqx" })).toBe(
      'No line holds "zzqx".',
    );
  });

  it("searches only the allowed sections when no path is given", async () => {
    const output = await customer.grep.run({ pattern: "VPN" });
    for (const line of output.split("\n")) {
      expect(line).toMatch(/^(faq|policies)\//);
    }
  });
});

describe("a path outside the allowed sections", () => {
  it.each([
    "it",
    "it/vpn-access",
    "people/parental-leave",
    "manuals/handling-a-refund-request#introduction",
  ])("gets the same error as a path that doesn't exist: %s", async (path) => {
    const plain = path.split("#")[0];
    const message = notFound(plain);
    if (plain.includes("/")) {
      await expect(customer.ls.run({ path })).rejects.toThrow(message);
      await expect(customer.cat.run({ path })).rejects.toThrow(message);
    } else {
      await expect(customer.ls.run({ path })).rejects.toThrow(message);
    }
    await expect(
      customer.grep.run({ pattern: "the", path: plain }),
    ).rejects.toThrow(message);
  });

  it.each(["legal", "policies/nope", "policies/customer-refunds/x"])(
    "is the error a wrong path gets: %s",
    async (path) => {
      await expect(customer.ls.run({ path })).rejects.toThrow(notFound(path));
      await expect(customer.cat.run({ path })).rejects.toThrow(notFound(path));
      await expect(customer.grep.run({ pattern: "the", path })).rejects.toThrow(
        notFound(path),
      );
    },
  );

  it("is open to an employee", async () => {
    expect(await employee.cat.run({ path: "it/vpn-access" })).toMatch(
      /^# VPN access\n/,
    );
  });
});
