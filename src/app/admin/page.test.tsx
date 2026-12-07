import { expect, test, vi } from "vitest";

import AdminPage from "./page";

const redirect = vi.hoisted(() =>
  vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT ${url}`);
  }),
);
vi.mock("next/navigation", () => ({ redirect }));

test("/admin opens on the overview", () => {
  expect(() => AdminPage()).toThrow("NEXT_REDIRECT /admin/overview");
  expect(redirect).toHaveBeenCalledWith("/admin/overview");
});
