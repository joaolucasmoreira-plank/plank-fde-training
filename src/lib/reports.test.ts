import { beforeEach, describe, expect, it, vi } from "vitest";

import { query } from "@/lib/db";
import { createRequest, deleteRequest } from "@/lib/requests/store";

import { latestReport, saveReport } from "./reports";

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
    await saveReport(id, { report: "First.", findings: [], dollars: 0.01 });
    await saveReport(id, {
      report: "Second.",
      findings: [finding(1)],
      dollars: 0.02,
    });
    const third = await saveReport(id, {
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
    await saveReport(first.id, { report: "Mine.", findings: [], dollars: 0 });

    expect((await latestReport(first.id))?.report).toBe("Mine.");
    expect(await latestReport(second.id)).toBeUndefined();
  });

  it("returns undefined for an id that isn't a uuid", async () => {
    expect(await latestReport("not-an-id")).toBeUndefined();
  });

  it("finds nothing once the request is deleted, its reports with it", async () => {
    const { id } = await createRequest(request);
    await saveReport(id, { report: "Gone soon.", findings: [], dollars: 0 });

    await deleteRequest(id);

    expect(await latestReport(id)).toBeUndefined();
    expect(
      await query("select 1 from reports where request_id = $1", [id]),
    ).toEqual([]);
  });
});
