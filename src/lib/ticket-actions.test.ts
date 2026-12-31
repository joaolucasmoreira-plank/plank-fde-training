import { beforeEach, describe, expect, it, vi } from "vitest";

import { reconcileNow, syncNow } from "./ticket-actions";

const mocks = vi.hoisted(() => ({
  refresh: vi.fn(),
  requireUser: vi.fn(async () => {}),
  syncTickets: vi.fn(),
  mapRequests: vi.fn(),
  mapContacts: vi.fn(),
  applyRules: vi.fn(),
  reconcile: vi.fn(),
}));
vi.mock("next/cache", () => ({ refresh: mocks.refresh }));
vi.mock("@/lib/auth", () => ({ requireUser: mocks.requireUser }));
vi.mock("@/lib/tickets", () => mocks);

beforeEach(() => vi.clearAllMocks());

it("syncs the tickets, the requests and the contacts", async () => {
  expect(await syncNow()).toEqual({});
  expect(mocks.syncTickets).toHaveBeenCalledOnce();
  expect(mocks.mapRequests).toHaveBeenCalledOnce();
  expect(mocks.mapContacts).toHaveBeenCalledOnce();
  expect(mocks.applyRules).toHaveBeenCalledOnce();
});

it("maps the requests and the contacts, and applies the rules, even when GitHub is down", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  mocks.syncTickets.mockRejectedValueOnce(new Error("unauthorized"));

  await syncNow();

  expect(mocks.mapRequests).toHaveBeenCalledOnce();
  expect(mocks.mapContacts).toHaveBeenCalledOnce();
  expect(mocks.applyRules).toHaveBeenCalledOnce();
  log.mockRestore();
});

describe.each([
  ["syncNow", syncNow, mocks.syncTickets, "WorkBot couldn't sync. Try again."],
  [
    "reconcileNow",
    reconcileNow,
    mocks.reconcile,
    "WorkBot couldn't reconcile, so it dropped nothing. Try again.",
  ],
])("%s", (_, action, work, message) => {
  it("does its work and refreshes the page", async () => {
    expect(await action()).toEqual({});
    expect(work).toHaveBeenCalledOnce();
    expect(mocks.refresh).toHaveBeenCalledOnce();
  });

  it("does nothing for someone who isn't an admin", async () => {
    mocks.requireUser.mockRejectedValueOnce(
      new Error("NEXT_HTTP_ERROR_FALLBACK;404"),
    );

    await expect(action()).rejects.toThrow("NEXT_HTTP_ERROR_FALLBACK;404");
    expect(mocks.requireUser).toHaveBeenCalledWith("/admin/tickets", "admin");
    expect(work).not.toHaveBeenCalled();
  });

  it("says it failed, without the reason, and refreshes the page", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    work.mockRejectedValueOnce(new Error("unauthorized"));

    expect(await action()).toEqual({ error: message });
    expect(mocks.refresh).toHaveBeenCalledOnce();
    expect(log).toHaveBeenCalledWith(expect.any(String), "unauthorized");
    log.mockRestore();
  });
});
