import { beforeEach, describe, expect, it, vi } from "vitest";

import { query } from "@/lib/db";
import { asOwner } from "@/lib/test-database";
import { createRequest, deleteRequest } from "@/lib/requests/store";

import {
  investigationQuestion,
  latestReport,
  linkDocuments,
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
  await asOwner("truncate requests cascade");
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

describe("linkDocuments", () => {
  const link = "[Customer refunds](/knowledge/policies/customer-refunds)";

  it("links a cited document to its page by its title, whether by path or slug", () => {
    expect(linkDocuments("Up to $200 [customer-refunds].")).toBe(
      `Up to $200 [${link}].`,
    );
    expect(
      linkDocuments("Yes [policies/customer-refunds#limits; it/vpn-access]."),
    ).toBe(`Yes [${link}; [VPN access](/knowledge/it/vpn-access)].`);
  });

  it("links the findings and the sources, keeping the owner and date", () => {
    const cited =
      "policies/customer-refunds: Customer refunds (Support, updated 2026-06-30)";
    const linked = `${link} (Support, updated 2026-06-30)`;
    expect(
      linkDocuments(
        `Findings:\n- Up to $200. [${cited}]\n\nSources:\n- ${cited}`,
      ),
    ).toBe(`Findings:\n- Up to $200. [${linked}]\n\nSources:\n- ${linked}`);
  });

  it.each([
    "The customer-refunds policy says so.",
    "Open [https://evil.example/?d=customer-refunds].",
    "See [the site](https://example.com/customer-refunds) [no-such-document].",
    "Sources:\n- https://example.com/customer-refunds",
  ])("leaves everything else as it is: %s", (text) => {
    expect(linkDocuments(text)).toBe(text);
  });
});
