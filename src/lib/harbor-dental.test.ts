import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The second customer, loaded as a build with CUSTOMER=harbor-dental loads it.

beforeEach(() => {
  vi.resetModules();
  vi.unstubAllEnvs();
  vi.stubEnv("ROUTES", "");
});

it("serves Harbor Dental from its files", async () => {
  vi.stubEnv("CUSTOMER", "harbor-dental");
  vi.stubEnv("ANTHROPIC_API_KEY", "sk-ant-api03-test");
  vi.stubEnv("GEMINI_API_KEY", "gemini-test");

  const { customer, settings, teams } = await import("./customer");
  expect(customer.assistant).toBe("DeskBot");
  expect(teams).toEqual(["frontdesk", "billing"]);

  const { systemPrompt } = await import("./system-prompt");
  expect(systemPrompt).toContain("DeskBot");
  expect(systemPrompt).toContain("Harbor Dental");
  expect(systemPrompt).toContain("Billing or Front desk");
  expect(systemPrompt).not.toMatch(/WorkBot|Fieldstone|Operations/);

  // Haiku, then Sonnet, never Gemini. The other tasks keep the defaults.
  expect(settings.routes.chat).toEqual(["anthropic/small", "anthropic/large"]);
  const { defaults } = await import("./settings");
  expect({ ...settings.routes, chat: defaults.routes.chat }).toEqual(
    defaults.routes,
  );
  const { modelFor } = await import("./routing");
  expect(modelFor("chat").modelId).toBe("claude-haiku-5-5");

  const { reviewerRole, teamOf } = await import("./rules");
  expect(teamOf({ title: "Insurance claim denied", labels: [] }).team).toBe(
    "billing",
  );
  expect(reviewerRole({ kind: "invoice", data: { total: 1001 } })).toBe(
    "billing-lead",
  );

  const { refused } = await import("./chat");
  expect(refused).toBe("DeskBot can't help with that.");

  const { createRequest } = await import("./requests/store");
  const request = { title: "A claim", details: "Denied.", priority: "normal" };
  expect(
    await createRequest({ ...request, team: "billing" } as never),
  ).toMatchObject({ team: "billing" });
  await expect(
    createRequest({ ...request, team: "finance" } as never),
  ).rejects.toThrow();
});

it.each([undefined, "", "fieldstone-supply"])(
  "serves Fieldstone Supply for %j",
  async (name) => {
    vi.stubEnv("CUSTOMER", name);
    const { customer } = await import("./customer");
    expect(customer.company.name).toBe("Fieldstone Supply");
  },
);

it("refuses a customer with no file, naming it", async () => {
  vi.stubEnv("CUSTOMER", "harbor-dentist");
  await expect(import("./customer")).rejects.toThrow(
    'CUSTOMER is "harbor-dentist", and content/customers/harbor-dentist.json can\'t be read.',
  );
});

it("refuses a name that could reach another folder", async () => {
  vi.stubEnv("CUSTOMER", "../defaults");
  await expect(import("./customer")).rejects.toThrow(
    'Invalid CUSTOMER "../defaults".',
  );
});

it("refuses a name too long for the database", async () => {
  vi.stubEnv("CUSTOMER", "a".repeat(44));
  await expect(import("./customer")).rejects.toThrow("at most 43 characters");
});

it("refuses to score Fieldstone Supply's eval cases", async () => {
  vi.stubEnv("CUSTOMER", "harbor-dental");
  await expect(import("./eval")).rejects.toThrow(
    "The evals' cases are Fieldstone Supply's",
  );
});

describe("a broken file", () => {
  afterEach(() => {
    vi.doUnmock("node:fs");
  });

  /** Reads `file` through `read`, and the others as they are. */
  function replace(file: string, read: () => string) {
    vi.stubEnv("CUSTOMER", "harbor-dental");
    vi.doMock("node:fs", async (importOriginal) => {
      const fs = await importOriginal<typeof import("node:fs")>();
      const readFileSync = (path: string, encoding: BufferEncoding) =>
        path.endsWith(file) ? read() : fs.readFileSync(path, encoding);
      return { ...fs, readFileSync };
    });
  }

  it("refuses a customer without its rules, rather than run without them", async () => {
    replace("harbor-dental.rules", () => {
      throw new Error("ENOENT");
    });
    await expect(import("./rules")).rejects.toThrow(
      "content/customers/harbor-dental.rules can't be read.",
    );
  });

  it("names a file that isn't JSON", async () => {
    replace("harbor-dental.json", () => "{");
    await expect(import("./customer")).rejects.toThrow(
      "content/customers/harbor-dental.json isn't JSON.",
    );
  });
});
