import { afterEach, describe, expect, it, vi } from "vitest";

import file from "../../content/customer.json";

import { customer, parseCustomer, teamList } from "./customer";

const [operations, ...others] = file.teams;
const legal = {
  id: "legal",
  label: "Legal",
  files: "contracts",
  helpsEmployees: true,
};

describe("parseCustomer", () => {
  it("reads the file", () => {
    expect(customer).toEqual(file);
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
      { chatSections: ["faq", "secrets"] },
      'chatSections.1: There is no section "secrets"',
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
  ])("refuses %s", (_, change, problem) => {
    expect(() => parseCustomer({ ...file, ...change })).toThrow(
      "content/customer.json is wrong.",
    );
    expect(() => parseCustomer({ ...file, ...change })).toThrow(problem);
  });
});

it("takes a customer with no ticketing system", () => {
  const { ticketRepository, ...rest } = file;
  expect(ticketRepository).toBeDefined();
  expect(parseCustomer(rest).ticketRepository).toBeUndefined();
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
    vi.doUnmock("../../content/customer.json");
    vi.resetModules();
  });

  /** Loads the modules after the file changed. */
  function change(contents: object) {
    vi.resetModules();
    vi.doMock("../../content/customer.json", () => ({
      default: { ...file, ...contents },
    }));
  }

  it("adds a team everywhere, on a database that already exists", async () => {
    const insert = `insert into requests (title, details, team, priority)
      values ('Check a contract', 'It ends in May.', 'legal', 'normal')`;
    const { query } = await import("./db");
    await expect(query(insert)).rejects.toThrow();

    change({ teams: [...file.teams, legal] });

    const { schema } = await import("./schema");
    for (const statement of schema) await query(statement);
    await query(insert);
    await query("truncate requests cascade");
    const { requestInputSchema } = await import("./requests/model");
    expect(requestInputSchema.shape.team.parse("legal")).toBe("legal");
    const { teams } = await import("./requests/options");
    expect(teams).toContain("legal");
    const { teamDisplay } = await import("@/components/request-tags");
    expect(teamDisplay.legal.label).toBe("Legal");
    expect(teamDisplay.legal.icon).toBeDefined();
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
    const { requestInputSchema } = await import("./requests/model");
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
