import { afterEach, describe, expect, it, vi } from "vitest";

import file from "../../content/customers/fieldstone-supply.json";

import { customer, parseCustomer, teamList } from "./customer";

const [operations, ...others] = file.teams;
const name = "content/customers/x.json";
const legal = {
  id: "legal",
  label: "Legal",
  files: "contracts",
  helpsEmployees: true,
};

describe("parseCustomer", () => {
  it("reads the file", () => {
    expect(customer).toEqual({ ...file, settings: {} });
  });

  it.each([
    [
      "a filing rule that names no team",
      { filing: { ...file.filing, letter: "legal" } },
      'filing.letter: There is no team "legal"',
    ],
    [
      "a default team that doesn't exist",
      { defaultTeam: "legal" },
      'defaultTeam: There is no team "legal"',
    ],
    [
      "an alert team that doesn't exist",
      { alertTeam: "legal" },
      'alertTeam: There is no team "legal"',
    ],
    [
      "an example for a team that doesn't exist",
      { exampleMatter: { matter: "Contracts", team: "legal" } },
      'exampleMatter.team: There is no team "legal"',
    ],
    [
      "a team named twice",
      { teams: [...file.teams, operations] },
      'teams.6.id: The team "operations" is named twice',
    ],
    [
      "a team id that isn't lowercase letters",
      { teams: [{ ...operations, id: "it'); --" }, ...others] },
      "teams.0.id: Use lowercase letters a to z only",
    ],
    [
      "no team that helps employees",
      { teams: file.teams.map((team) => ({ ...team, helpsEmployees: false })) },
      "teams: At least one team must help employees",
    ],
    [
      "an example for a team that doesn't help employees",
      { exampleMatter: { matter: "Refunds", team: "support" } },
      'exampleMatter.team: The team "support" doesn\'t help employees',
    ],
    [
      "a section of the knowledge base that doesn't exist",
      { publicSections: ["faq", "secrets"] },
      'publicSections.1: There is no section "secrets"',
    ],
    [
      "a ticket repository without its owner",
      { ticketRepository: "workbot-tickets" },
      "ticketRepository: Use <owner>/<repository>",
    ],
    [
      "a role named twice",
      { roles: [...file.roles, ...file.roles] },
      'roles.1.id: The role "finance-lead" is named twice',
    ],
    ["a key it doesn't know", { teem: "it" }, "teem"],
    [
      "a task that doesn't exist",
      { settings: { routes: { titles: ["google/small"] } } },
      "settings.routes",
    ],
    [
      "a model that doesn't exist",
      { settings: { routes: { chat: ["mistral/small"] } } },
      "settings.routes.chat.0",
    ],
    [
      "a task with no models",
      { settings: { routes: { chat: [] } } },
      "settings.routes.chat",
    ],
    [
      "a model named twice",
      { settings: { routes: { chat: ["google/small", "google/small"] } } },
      "settings.routes.chat: A route is named twice",
    ],
    [
      "an age that isn't above 0",
      { settings: { webPages: { freshHours: 0 } } },
      "settings.webPages.freshHours",
    ],
    [
      "a page fresh for longer than the default keeps it",
      { settings: { webPages: { freshHours: 25 } } },
      "settings.webPages: A page can't be fresh for longer than it's kept",
    ],
    ...[
      [{ traceDays: 91 }, "traceDays: Keep at most the default's 90 days"],
      [{ logDays: 31 }, "logDays: Keep at most the default's 30 days"],
      [{ uploadDays: 31 }, "uploadDays: Keep at most the default's 30 days"],
      [{ uploadDays: 0 }, "uploadDays"],
      [{ traceDays: 1.5 }, "traceDays"],
      [{ logDays: 6 }, "logDays: Keep at least 7 days"],
      [{ noteDays: 5 }, "noteDays"],
    ].map(([retention, problem]): [string, object, string] => [
      `the retention ${JSON.stringify(retention)}`,
      { settings: { retention } },
      problem as string,
    ]),
    ["an unknown setting", { settings: { theme: "dark" } }, "theme"],
  ])("refuses %s", (_, change, problem) => {
    expect(() => parseCustomer({ ...file, ...change }, name)).toThrow(
      `${name} is wrong.`,
    );
    expect(() => parseCustomer({ ...file, ...change }, name)).toThrow(problem);
  });
});

it("takes a customer with no ticketing system", () => {
  const { ticketRepository, ...rest } = file;
  expect(ticketRepository).toBeDefined();
  expect(parseCustomer(rest, name).ticketRepository).toBeUndefined();
});

describe("teamList", () => {
  it("lists the teams that help employees by name", () => {
    expect(teamList(customer)).toBe(
      "Engineering, Finance, IT, Operations or People",
    );
  });
});

describe("another customer's file", () => {
  afterEach(() => {
    vi.doUnmock("node:fs");
    vi.resetModules();
  });

  /** Loads the modules after the file changed. */
  function change(contents: object) {
    vi.resetModules();
    vi.doMock("node:fs", async (importOriginal) => {
      const fs = await importOriginal<typeof import("node:fs")>();
      const readFileSync = (path: string, ...rest: [BufferEncoding]) =>
        path.endsWith("fieldstone-supply.json")
          ? JSON.stringify({ ...file, ...contents })
          : fs.readFileSync(path, ...rest);
      return { ...fs, readFileSync };
    });
  }

  it("adds a team everywhere, on a database that already exists", async () => {
    const insert = `insert into requests (title, details, team, priority)
      values ('Check a contract', 'It ends in May.', 'legal', 'normal')`;
    const { query } = await import("./db");
    const { asOwner } = await import("./test-database");
    await expect(query(insert)).rejects.toThrow();

    change({ teams: [...file.teams, legal] });

    const { schema } = await import("./schema");
    await asOwner(...schema);
    await query(insert);
    await asOwner("truncate requests cascade");
    const { requestInputSchema } = await import("./requests/schemas");
    expect(requestInputSchema.shape.team.parse("legal")).toBe("legal");
    const { teamLabels, teams } = await import("./customer");
    expect(teams).toContain("legal");
    expect(teamLabels.legal).toBe("Legal");
    const { Triage } = await import("./intake");
    expect(Triage.shape.team.description).toContain("legal for contracts.");
  });

  it("files documents and unclear requests where it says", async () => {
    change({
      defaultTeam: "people",
      filing: {
        invoice: "it",
        complaintEmail: "finance",
        questionEmail: "people",
        otherEmail: "engineering",
        letter: "support",
        job: "people",
      },
    });

    const { toRequest } = await import("./documents");
    const email = (intent: "complaint" | "question" | "request") =>
      toRequest({
        kind: "email",
        data: {
          from: null,
          to: [],
          date: null,
          subject: null,
          intent,
          actions: [],
          urgency: "normal",
        },
      } as never).team;
    expect(email("complaint")).toBe("finance");
    expect(email("question")).toBe("people");
    expect(email("request")).toBe("engineering");
    const { requestInputSchema } = await import("./requests/schemas");
    expect(
      requestInputSchema.parse({ title: "Chairs", details: "Two broke." }).team,
    ).toBe("people");
  });

  it("names the company and the assistant in the prompts", async () => {
    change({
      company: { name: "Northwind", description: "a bakery" },
      assistant: "Crumb",
    });

    const { investigatePrompt } = await import("./investigate");
    const { researchPrompt } = await import("./research-agent");
    const { orchestratorPrompt, researcherPrompt, writerPrompt } =
      await import("./reply");
    const { extractionInstructions } = await import("./memory");
    expect(investigatePrompt).toContain("about Northwind, a bakery.");
    expect(researchPrompt).toContain("about Northwind, a bakery, in its");
    for (const prompt of [orchestratorPrompt, researcherPrompt, writerPrompt]) {
      expect(prompt).toContain("Northwind");
    }
    expect(extractionInstructions([])).toContain("sent to Crumb");
    const { summaryInstructions, transcriptOf } = await import("./context");
    expect(summaryInstructions).not.toContain("WorkBot");
    expect(
      transcriptOf([
        {
          id: "1",
          role: "assistant",
          parts: [{ type: "text", text: "Hello." }],
        },
      ]),
    ).toContain("Crumb: Hello.");
  });

  it("sorts requests by the name a team shows", async () => {
    change({
      teams: [{ ...operations, label: "Administration" }, ...others],
    });

    const { sortRequests } = await import("./requests/sort");
    const requests = [{ team: "finance" }, { team: "operations" }] as never;
    expect(
      sortRequests(requests, { key: "team", dir: "asc" }).map(
        ({ team }) => team,
      ),
    ).toEqual(["operations", "finance"]);
  });
});
