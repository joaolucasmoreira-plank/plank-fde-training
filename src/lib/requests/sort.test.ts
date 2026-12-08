import { describe, expect, it } from "vitest";

import type { WorkRequest } from "./model";
import { parseSort, sortHref, sortRequests } from "./sort";

let n = 0;
const request = (overrides: Partial<WorkRequest>): WorkRequest => ({
  id: crypto.randomUUID(),
  title: `Request ${++n}`,
  details: "Details",
  team: "operations",
  priority: "normal",
  status: "open",
  createdAt: "2026-12-07T12:00:00.000Z",
  ...overrides,
});

const titles = (requests: WorkRequest[]) => requests.map((r) => r.title);

describe("parseSort", () => {
  it("reads a known column and direction", () => {
    expect(parseSort({ sort: "team", dir: "desc" })).toEqual({
      key: "team",
      dir: "desc",
    });
  });

  it("uses the column's first direction when none is given", () => {
    expect(parseSort({ sort: "priority" })).toEqual({
      key: "priority",
      dir: "desc",
    });
    expect(parseSort({ sort: "title", dir: "sideways" })).toEqual({
      key: "title",
      dir: "asc",
    });
  });

  it("falls back to newest first for a missing or unknown column", () => {
    expect(parseSort({})).toBeNull();
    expect(parseSort({ sort: "createdAt" })).toBeNull();
    expect(parseSort({ sort: "__proto__" })).toBeNull();
  });

  it("takes the first value when a parameter repeats", () => {
    expect(
      parseSort({ sort: ["status", "team"], dir: ["desc", "asc"] }),
    ).toEqual({ key: "status", dir: "desc" });
  });
});

describe("sortRequests", () => {
  const list = [
    request({ title: "beta", team: "people", priority: "low", status: "done" }),
    request({ title: "Alpha", team: "it", priority: "urgent", status: "open" }),
    request({
      title: "gamma",
      team: "finance",
      priority: "high",
      status: "in_progress",
    }),
    request({
      title: "Request 10",
      team: "it",
      priority: "high",
      status: "open",
    }),
    request({
      title: "Request 9",
      team: "it",
      priority: "normal",
      status: "open",
    }),
  ];

  it("keeps newest first without a sort", () => {
    expect(sortRequests(list, null)).toBe(list);
  });

  it("sorts titles A to Z, ignoring case and reading numbers as numbers", () => {
    expect(titles(sortRequests(list, { key: "title", dir: "asc" }))).toEqual([
      "Alpha",
      "beta",
      "gamma",
      "Request 9",
      "Request 10",
    ]);
  });

  it("sorts priority by severity, most severe first", () => {
    expect(
      sortRequests(list, { key: "priority", dir: "desc" }).map(
        (r) => r.priority,
      ),
    ).toEqual(["urgent", "high", "high", "normal", "low"]);
  });

  it("sorts status in the order work moves", () => {
    expect(
      sortRequests(list, { key: "status", dir: "asc" }).map((r) => r.status),
    ).toEqual(["open", "open", "open", "in_progress", "done"]);
  });

  it("keeps newest first between ties, in both directions", () => {
    for (const dir of ["asc", "desc"] as const) {
      const itTitles = titles(sortRequests(list, { key: "team", dir })).filter(
        (title) => list.find((r) => r.title === title)?.team === "it",
      );
      expect(itTitles).toEqual(["Alpha", "Request 10", "Request 9"]);
    }
  });

  it("doesn't change the list it is given", () => {
    const before = titles(list);
    sortRequests(list, { key: "title", dir: "desc" });
    expect(titles(list)).toEqual(before);
  });
});

describe("sortHref", () => {
  it("starts an inactive column in its first direction", () => {
    expect(sortHref("priority", null)).toBe("?sort=priority&dir=desc");
    expect(sortHref("title", { key: "priority", dir: "desc" })).toBe(
      "?sort=title&dir=asc",
    );
  });

  it("keeps the filters after the sort", () => {
    expect(sortHref("team", null, { team: "it", status: "done" })).toBe(
      "?sort=team&dir=asc&team=it&status=done",
    );
  });

  it("reverses the active column", () => {
    expect(sortHref("title", { key: "title", dir: "asc" })).toBe(
      "?sort=title&dir=desc",
    );
    expect(sortHref("priority", { key: "priority", dir: "desc" })).toBe(
      "?sort=priority&dir=asc",
    );
  });
});
