// @vitest-environment happy-dom
import { act, Activity } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vitest";

import { ServicesPanel } from "@/components/service-forms";
import { makeKey } from "@/lib/service-actions";
import type { Service } from "@/lib/services";

vi.mock("@/lib/people-actions", () => ({ submitPerson: vi.fn() }));
vi.mock("@/lib/service-actions", () => ({
  makeKey: vi.fn(),
  changeService: vi.fn(),
}));

const key = {
  id: "00000000-0000-4000-8000-000000000001",
  last4: "hGoY",
  issuedBy: "ana@example.com",
  expiresAt: new Date("2027-01-07T12:00:00Z"),
  expired: false,
  lastUsedAt: null,
  revokedAt: null,
};
const services: Service[] = [
  {
    name: "Intake",
    level: "agent",
    keys: [
      key,
      { ...key, id: "00000000-0000-4000-8000-000000000003", last4: "wXyZ" },
      {
        ...key,
        id: "00000000-0000-4000-8000-000000000002",
        last4: "9xQz",
        issuedBy: "terminal",
        expiresAt: null,
        lastUsedAt: new Date("2026-12-31T09:05:00Z"),
        revokedAt: new Date("2026-12-31T12:00:00Z"),
      },
    ],
  },
];

let root: ReturnType<typeof createRoot>;
let container: HTMLElement;
const show = (mode: "visible" | "hidden" = "visible", list = services) =>
  act(async () =>
    root.render(
      <Activity mode={mode}>
        <ServicesPanel services={list} />
      </Activity>,
    ),
  );
const submit = (form: Element) =>
  act(async () => {
    form.dispatchEvent(
      new SubmitEvent("submit", { bubbles: true, cancelable: true }),
    );
  });

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  document.body.innerHTML = "";
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  await show();
});

it("lists each key's last 4 characters, how it stands and who issued it", () => {
  const [working, , revoked] = container.querySelectorAll("li");
  expect(working.textContent).toBe(
    "…hGoY expires 7 Jan 2027never used · by ana@example.comRevoke",
  );
  expect(revoked.textContent).toMatch(
    /^…9xQz revoked 31 Dec 2026used 31 Dec, 09:05 UTC · by terminal$/,
  );
});

const issue = (key: string) =>
  vi.mocked(makeKey).mockResolvedValueOnce({
    issued: { service: "Intake", key },
    added: 1,
  });

it("shows new keys until the page is left, and never sends one back", async () => {
  const form = container.querySelector("form")!;
  issue("wb_first_hGoY");
  await submit(form);
  issue("wb_second_wXyZ");
  await submit(form);
  vi.mocked(makeKey).mockResolvedValueOnce({ error: "Write a name." });
  await submit(form);
  expect(
    [...container.querySelectorAll("div > code")].map((c) => c.textContent),
  ).toEqual(["wb_first_hGoY", "wb_second_wXyZ"]);
  expect(vi.mocked(makeKey).mock.lastCall![0]).toEqual({ added: 1 });

  await show("hidden");
  await show();
  expect(container.textContent).not.toContain("wb_");
});

it("stops showing a new key once it's revoked", async () => {
  issue("wb_first_hGoY");
  await submit(container.querySelector("form")!);
  expect(container.textContent).toContain("wb_first_hGoY");
  const revoked = { ...key, revokedAt: new Date() };
  await show("visible", [{ ...services[0], keys: [revoked] }]);
  expect(container.textContent).not.toContain("wb_");
});

it("starts at 7 days, and keeps another choice after an error", async () => {
  const form = container.querySelector("form")!;
  const expiry = () =>
    form.querySelector<HTMLInputElement>('input[name="expiry"]')!.value;
  expect(expiry()).toBe("7");
  await act(async () =>
    form.querySelector<HTMLElement>("#service-expiry")!.click(),
  );
  const never = [
    ...document.querySelectorAll<HTMLElement>('[role="option"]'),
  ].find((one) => one.textContent === "Never")!;
  await act(async () => never.click());
  expect(expiry()).toBe("never");

  vi.mocked(makeKey).mockResolvedValueOnce({ error: "No", added: 0 });
  await submit(form);
  expect(expiry()).toBe("never");
});

it("puts an error beside the form it came from", async () => {
  const newKey = container.querySelector('[aria-label="New key for Intake"]')!;
  vi.mocked(makeKey).mockResolvedValueOnce({
    error: "Choose from 1 to 365 days, or never.",
    service: "Intake",
  });
  await submit(newKey.closest("form")!);
  const cell = container.querySelector("td:last-child")!;
  expect(cell.textContent).toContain("Choose from 1 to 365 days, or never.");
  expect(container.querySelector("form")!.textContent).not.toContain("Choose");
});
