import { describe, expect, it } from "vitest";

import { countByStatus } from "./stats";

describe("countByStatus", () => {
  it("counts every status, with 0 for the empty ones", () => {
    expect(countByStatus([])).toEqual({ open: 0, in_progress: 0, done: 0 });
  });

  it("counts each request under its status", () => {
    expect(
      countByStatus([
        { status: "open" },
        { status: "done" },
        { status: "open" },
        { status: "in_progress" },
        { status: "open" },
      ]),
    ).toEqual({ open: 3, in_progress: 1, done: 1 });
  });
});
