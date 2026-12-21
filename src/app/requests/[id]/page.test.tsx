import { describe, expect, it, vi } from "vitest";

import { pageInvestigationTime } from "@/lib/investigate";
import { pageRecordingTime } from "@/lib/video";

import { maxDuration } from "./page";

vi.mock("@/lib/auth", () => ({ currentUser: vi.fn(), requireUser: vi.fn() }));

describe("the request page", () => {
  it("runs long enough for the Research section's investigation to save its report", () => {
    expect(maxDuration).toBe(300);
    expect(pageInvestigationTime).toBeLessThan(maxDuration * 1000);
  });

  it("runs long enough for a recording read until its deadline to be saved", () => {
    expect(pageRecordingTime).toBe(240_000);
    expect(pageRecordingTime).toBeLessThan(maxDuration * 1000);
  });
});
