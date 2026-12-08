import { describe, expect, it } from "vitest";

import {
  filterHref,
  filterRequests,
  filtersSchema,
  isFiltered,
  parseFilters,
} from "./filter";
import type { WorkRequest } from "./model";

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

describe("parseFilters", () => {
  it("reads a known team and status", () => {
    expect(parseFilters({ team: "finance", status: "in_progress" })).toEqual({
      team: "finance",
      status: "in_progress",
    });
  });

  it("sets no filter when a parameter is missing", () => {
    expect(parseFilters({})).toEqual({});
    expect(parseFilters({ team: "it" })).toEqual({ team: "it" });
  });

  it("drops unknown values instead of failing", () => {
    expect(parseFilters({ team: "marketing", status: "closed" })).toEqual({});
    expect(parseFilters({ team: "__proto__", status: "" })).toEqual({});
    expect(parseFilters({ team: "Finance" })).toEqual({});
    expect(parseFilters({ team: "people", status: "nope" })).toEqual({
      team: "people",
    });
  });

  it("takes the first value when a parameter repeats", () => {
    expect(
      parseFilters({ team: ["it", "finance"], status: ["done", "open"] }),
    ).toEqual({ team: "it", status: "done" });
  });

  it("ignores other parameters", () => {
    expect(
      parseFilters({ sort: "title", dir: "asc", extra: "x", team: "it" }),
    ).toEqual({ team: "it" });
  });

  it("validates through the Zod schema", () => {
    expect(filtersSchema.safeParse({ team: 42 })).toEqual({
      success: true,
      data: { team: undefined, status: undefined },
    });
  });
});

describe("filterRequests", () => {
  const list = [
    request({ title: "a", team: "it", status: "open" }),
    request({ title: "b", team: "finance", status: "open" }),
    request({ title: "c", team: "it", status: "done" }),
    request({ title: "d", team: "it", status: "open" }),
  ];
  const titles = (requests: WorkRequest[]) => requests.map((r) => r.title);

  it("returns the list as is without filters", () => {
    expect(filterRequests(list, {})).toBe(list);
  });

  it("keeps only the chosen team, in order", () => {
    expect(titles(filterRequests(list, { team: "it" }))).toEqual([
      "a",
      "c",
      "d",
    ]);
  });

  it("keeps only the chosen status", () => {
    expect(titles(filterRequests(list, { status: "done" }))).toEqual(["c"]);
  });

  it("combines team and status", () => {
    expect(
      titles(filterRequests(list, { team: "it", status: "open" })),
    ).toEqual(["a", "d"]);
    expect(filterRequests(list, { team: "people", status: "open" })).toEqual(
      [],
    );
  });
});

describe("isFiltered", () => {
  it("is true only when a filter is set", () => {
    expect(isFiltered({})).toBe(false);
    expect(isFiltered({ status: "done" })).toBe(true);
  });
});

describe("filterHref", () => {
  it("sets a filter and keeps the other one", () => {
    expect(filterHref({ team: "it" }, { status: "done" }, null)).toBe(
      "?team=it&status=done",
    );
  });

  it("replaces the current value of the same filter", () => {
    expect(filterHref({ team: "it" }, { team: "finance" }, null)).toBe(
      "?team=it",
    );
  });

  it("clears a filter", () => {
    expect(
      filterHref({ team: undefined }, { team: "it", status: "open" }, null),
    ).toBe("?status=open");
  });

  it("keeps the active sort", () => {
    expect(
      filterHref({ status: "open" }, {}, { key: "priority", dir: "desc" }),
    ).toBe("?status=open&sort=priority&dir=desc");
  });

  it("links to the plain list when nothing is left", () => {
    expect(filterHref({ team: undefined }, { team: "it" }, null)).toBe(
      "/requests",
    );
  });
});
