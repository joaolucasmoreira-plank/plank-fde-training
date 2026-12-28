import { beforeEach, expect, it, vi } from "vitest";

import { syncNow } from "./ticket-actions";

const mocks = vi.hoisted(() => ({
  refresh: vi.fn(),
  requireAdmin: vi.fn(async () => {}),
  syncTickets: vi.fn(async () => 3),
}));
vi.mock("next/cache", () => ({ refresh: mocks.refresh }));
vi.mock("@/lib/auth", () => ({ requireAdmin: mocks.requireAdmin }));
vi.mock("@/lib/tickets", () => ({ syncTickets: mocks.syncTickets }));

beforeEach(() => vi.clearAllMocks());

it("pulls the tickets and refreshes the page", async () => {
  expect(await syncNow()).toEqual({});
  expect(mocks.syncTickets).toHaveBeenCalledOnce();
  expect(mocks.refresh).toHaveBeenCalledOnce();
});

it("pulls nothing for someone who isn't an admin", async () => {
  mocks.requireAdmin.mockRejectedValueOnce(
    new Error("NEXT_HTTP_ERROR_FALLBACK;404"),
  );

  await expect(syncNow()).rejects.toThrow("NEXT_HTTP_ERROR_FALLBACK;404");
  expect(mocks.requireAdmin).toHaveBeenCalledWith("/admin/tickets");
  expect(mocks.syncTickets).not.toHaveBeenCalled();
});

it("says a pull failed, without the reason, and refreshes the page", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  mocks.syncTickets.mockRejectedValueOnce(new Error("unauthorized"));

  expect(await syncNow()).toEqual({
    error: "WorkBot couldn't pull the tickets. Try again.",
  });
  expect(mocks.refresh).toHaveBeenCalledOnce();
  expect(log).toHaveBeenCalledWith(
    "Pulling the tickets failed:",
    "unauthorized",
  );
  log.mockRestore();
});
