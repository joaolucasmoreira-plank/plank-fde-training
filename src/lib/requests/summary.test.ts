import { beforeEach, describe, expect, it, vi } from "vitest";

import * as db from "@/lib/db";
import { asOwner } from "@/lib/test-database";
import { query } from "@/lib/db";

import { createRequest } from "./store";
import { latestCount, requestSummary } from "./summary";

beforeEach(async () => {
  await asOwner("truncate requests cascade");
});

function file(title: string, team: string, priority: string) {
  return createRequest({ title, details: "Details.", team, priority });
}

describe("requestSummary", () => {
  it("counts nothing, with every status, team and priority at 0, when there are no requests", async () => {
    expect(await requestSummary()).toEqual({
      total: 0,
      byStatus: { open: 0, in_progress: 0, done: 0 },
      byTeam: {
        operations: 0,
        engineering: 0,
        finance: 0,
        people: 0,
        it: 0,
        support: 0,
      },
      byPriority: { low: 0, normal: 0, high: 0, urgent: 0 },
      openByTeam: {
        operations: 0,
        engineering: 0,
        finance: 0,
        people: 0,
        it: 0,
        support: 0,
      },
      openByPriority: { low: 0, normal: 0, high: 0, urgent: 0 },
      latest: [],
    });
  });

  it("counts the requests in total, by status, by team and by priority", async () => {
    await file("Laptop", "it", "high");
    await file("Monitor", "it", "low");
    const payroll = await file("Payroll", "finance", "urgent");
    await query("update requests set status = 'done' where id = $1", [
      payroll.id,
    ]);

    const summary = await requestSummary();

    expect(summary.total).toBe(3);
    expect(summary.byStatus).toEqual({ open: 2, in_progress: 0, done: 1 });
    expect(summary.byTeam).toEqual({
      operations: 0,
      engineering: 0,
      finance: 1,
      people: 0,
      it: 2,
      support: 0,
    });
    expect(summary.byPriority).toEqual({
      low: 1,
      normal: 0,
      high: 1,
      urgent: 1,
    });
  });

  it("counts only open requests by team and by priority, 0 where a team or priority has only closed ones", async () => {
    await file("Laptop", "it", "high");
    const monitor = await file("Monitor", "it", "high");
    await query("update requests set status = 'done' where id = $1", [
      monitor.id,
    ]);
    const payroll = await file("Payroll", "finance", "urgent");
    await query("update requests set status = 'in_progress' where id = $1", [
      payroll.id,
    ]);

    const summary = await requestSummary();

    expect(summary.byTeam.it).toBe(2);
    expect(summary.byPriority.high).toBe(2);
    expect(summary.openByTeam).toEqual({
      operations: 0,
      engineering: 0,
      finance: 0,
      people: 0,
      it: 1,
      support: 0,
    });
    expect(summary.openByPriority).toEqual({
      low: 0,
      normal: 0,
      high: 1,
      urgent: 0,
    });
  });

  it(`holds the ${latestCount} latest requests, newest first, without their details`, async () => {
    const titles = Array.from({ length: latestCount + 2 }, (_, i) => `R${i}`);
    for (const title of titles) await file(title, "people", "normal");

    const { total, latest } = await requestSummary();

    expect(total).toBe(latestCount + 2);
    expect(latest.map(({ title }) => title)).toEqual(
      titles.toReversed().slice(0, latestCount),
    );
    expect(latest[0]).toEqual({
      id: expect.any(String),
      title: titles.at(-1),
      team: "people",
      priority: "normal",
      status: "open",
      createdAt: expect.stringMatching(/Z$/),
    });
  });

  it("reads everything in one statement", async () => {
    await file("Laptop", "it", "high");
    const spy = vi.spyOn(db, "query");

    await requestSummary();

    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][0]).toMatch(
      /group by grouping sets \(\(\), \(status\), \(team\), \(priority\)\)/,
    );
    spy.mockRestore();
  });
});
