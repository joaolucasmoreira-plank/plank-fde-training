import { beforeEach, describe, expect, it, vi } from "vitest";

import { query } from "@/lib/db";
import { schema } from "@/lib/schema";
import { createRequest, deleteRequest } from "@/lib/requests/store";

import {
  investigationQuestion,
  latestReport,
  reportIsCurrent,
  saveReport,
} from "./reports";

vi.mock("next/server", () => ({ connection: vi.fn(async () => {}) }));

const request = {
  title: "Refund a damaged order",
  details: "Box arrived crushed.",
};

const finding = (n: number) => ({
  text: `Finding ${n}.`,
  source: n % 2 ? "customer-refunds" : "https://example.com/returns",
});

beforeEach(async () => {
  await query("truncate requests cascade");
});

describe("saveReport", () => {
  it("saves a report on a request and returns it", async () => {
    const { id } = await createRequest(request);
    const before = Date.now();

    const saved = await saveReport(id, {
      question: "Q",
      report: "Refunds take 5 days.",
      findings: [finding(1)],
      dollars: 0.0123,
    });

    expect(saved).toMatchObject({
      requestId: id,
      report: "Refunds take 5 days.",
      findings: [finding(1)],
      dollars: 0.0123,
    });
    expect(Date.parse(saved.createdAt)).toBeGreaterThanOrEqual(before - 1000);
  });
});

describe("latestReport", () => {
  it("returns the newest of several reports, with its findings parsed", async () => {
    const { id } = await createRequest(request);
    await saveReport(id, {
      question: "Q",
      report: "First.",
      findings: [],
      dollars: 0.01,
    });
    await saveReport(id, {
      question: "Q",
      report: "Second.",
      findings: [finding(1)],
      dollars: 0.02,
    });
    const third = await saveReport(id, {
      question: "Q",
      report: "Third.",
      findings: [finding(1), finding(2)],
      dollars: 0.03,
    });

    const latest = await latestReport(id);

    expect(latest).toEqual(third);
    expect(latest?.findings).toEqual([finding(1), finding(2)]);
    expect(latest?.findings.length).toBe(2);
  });

  it("keeps each request's reports apart", async () => {
    const first = await createRequest(request);
    const second = await createRequest(request);
    await saveReport(first.id, {
      question: "Q",
      report: "Mine.",
      findings: [],
      dollars: 0,
    });

    expect((await latestReport(first.id))?.report).toBe("Mine.");
    expect(await latestReport(second.id)).toBeUndefined();
  });

  it("returns undefined for an id that isn't a uuid", async () => {
    expect(await latestReport("not-an-id")).toBeUndefined();
  });

  it("finds nothing once the request is deleted, its reports with it", async () => {
    const { id } = await createRequest(request);
    await saveReport(id, {
      question: "Q",
      report: "Gone soon.",
      findings: [],
      dollars: 0,
    });

    await deleteRequest(id);

    expect(await latestReport(id)).toBeUndefined();
    expect(
      await query("select 1 from reports where request_id = $1", [id]),
    ).toEqual([]);
  });
});

it("refuses findings that aren't a JSON array", async () => {
  const { id } = await createRequest(request);

  await expect(
    query(
      `insert into reports (request_id, question, report, findings, dollars)
       values ($1, 'Q', 'R', to_jsonb($2::text), 0)`,
      [id, "[]"],
    ),
  ).rejects.toThrow(/check constraint/);
});

it("repairs findings saved as one JSON string when the schema runs", async () => {
  const { id } = await createRequest(request);
  await query("alter table reports drop constraint reports_findings_check");
  await query(
    `insert into reports (request_id, question, report, findings, dollars)
     values ($1, 'Q', 'R', to_jsonb($2::text), 0)`,
    [id, JSON.stringify([{ text: "A fact.", source: "faq/returns" }])],
  );

  for (const statement of schema) await query(statement);

  expect((await latestReport(id))?.findings).toEqual([
    { text: "A fact.", source: "faq/returns" },
  ]);
  await query(
    `alter table reports add constraint reports_findings_check
       check (jsonb_typeof(findings) = 'array')`,
  );
});

describe("reportIsCurrent", () => {
  const question = investigationQuestion(request);

  it("is current while the title and details are the ones investigated", () => {
    expect(question).toBe("Refund a damaged order\n\nBox arrived crushed.");
    expect(reportIsCurrent({ question }, request)).toBe(true);
  });

  it("isn't once the title or details change", () => {
    expect(
      reportIsCurrent({ question }, { ...request, title: "Refund an order" }),
    ).toBe(false);
    expect(
      reportIsCurrent({ question }, { ...request, details: "Box was wet." }),
    ).toBe(false);
  });
});
