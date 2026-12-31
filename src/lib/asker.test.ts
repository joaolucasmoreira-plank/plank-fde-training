import { beforeEach, describe, expect, it, vi } from "vitest";

import { currentUser } from "@/lib/auth";

import { askerId } from "./asker";

// src/lib/auth.test.ts tests who counts as signed in.
vi.mock("@/lib/auth", () => ({ currentUser: vi.fn() }));

beforeEach(() => {
  vi.mocked(currentUser).mockReset();
});

describe("askerId", () => {
  it("is the signed-in person's email", async () => {
    vi.mocked(currentUser).mockResolvedValue({
      email: "ana@example.com",
      name: "Ana",
      level: "agent",
    });
    expect(await askerId()).toBe("ana@example.com");
  });

  it("is undefined when no one is signed in, never a shared id", async () => {
    vi.mocked(currentUser).mockResolvedValue(null);
    expect(await askerId()).toBeUndefined();
  });
});
