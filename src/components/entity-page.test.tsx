// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { AccountNav } from "@/components/account-nav";
import { EntityForm } from "@/components/entity-form";
import { EntityPage, EntityRecords } from "@/components/entity-page";
import type { User } from "@/lib/auth";
import type { Level } from "@/lib/levels";
import { isGuardedPath } from "@/lib/auth-paths";
import { asOwner } from "@/lib/test-database";
import { suppliersEntity } from "@/lib/fixtures/entity";
import type { Entity } from "@/lib/entity";
import { entities } from "@/lib/entities";
import { submitRecord } from "@/lib/entity-actions";
import { listRecords } from "@/lib/entity-store";
import { takeRateLimit } from "@/lib/rate-limit";

const auth = vi.hoisted(() => {
  const ana = {
    email: "ana@example.com",
    name: "Ana",
    level: "admin" as Level,
  };
  const signedIn = async () => ana;
  return {
    requireUser:
      vi.fn<(path: string, needed: Level) => Promise<User>>(signedIn),
    currentUser: vi.fn<() => Promise<User>>(signedIn),
  };
});
vi.mock("@/lib/auth", () => auth);
vi.mock("@/lib/auth-actions", () => ({ signOut: vi.fn() }));
vi.mock("next/server", () => ({ connection: async () => {} }));
// The database makes this entity's table, as it makes the real ones'.
vi.mock("@/lib/entities", async () => {
  const { suppliersEntity } = await import("@/lib/fixtures/entity");
  return { entities: [suppliersEntity] };
});
const refresh = vi.hoisted(() => vi.fn());
vi.mock("next/cache", () => ({ refresh }));
vi.mock("@/lib/rate-limit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/rate-limit")>();
  return { ...actual, takeRateLimit: vi.fn(actual.takeRateLimit) };
});
// The links as `pnpm generate` writes them for an entity open to anyone signed in.
vi.mock("@/lib/entity-links", () => ({
  entityLinks: { admin: [], user: [{ href: "/badges", label: "Badges" }] },
}));

beforeEach(async () => {
  await asOwner("truncate suppliers, rate_limits");
  vi.clearAllMocks();
});

const submit = (fields: Record<string, string>, plural = "suppliers") => {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields))
    form.set(`field-${name}`, value);
  return submitRecord(plural, {}, form);
};
const page = async (entity: Entity = suppliersEntity) =>
  renderToStaticMarkup(await EntityRecords({ entity }));

describe("an entity's page", () => {
  it("has a field for each in the description, and notes across the full width", async () => {
    const markup = await page();

    expect(auth.requireUser).toHaveBeenCalledWith("/admin/suppliers", "admin");
    expect(markup).toMatch(/<input[^>]*id="field-name"[^>]*maxLength="200"/i);
    expect(markup).toMatch(
      /<input[^>]*type="email"[^>]*id="field-email"|<input[^>]*id="field-email"[^>]*type="email"/,
    );
    expect(markup).toMatch(
      /<input[^>]*type="tel"[^>]*id="field-phone"|<input[^>]*id="field-phone"[^>]*type="tel"/,
    );
    expect(markup).toMatch(/name="field-paymentTerms" value="Net 30"/);
    expect(markup).toMatch(/sm:col-span-2"><label[^>]*for="field-notes">Notes/);
    expect(markup.match(/sm:col-span-2/g)).toHaveLength(1);
    // A bare name, such as reset, could hide one of the form's own methods.
    expect(markup).not.toMatch(/ name="(?!field-)/);
    expect(markup).toContain(">Add supplier</button>");
    expect(markup).toContain("No suppliers yet.");
  });

  it("lists each record with a column per field and when it was added", async () => {
    await submit({ name: "Acme", email: "sales@acme.example" });
    await submit({ name: "Bolt", notes: "First line\r\nSecond line" });

    const markup = await page();
    const heads = [...markup.matchAll(/<th data[^>]*>(.*?)<\/th>/g)].map(
      ([, text]) => text,
    );
    expect(heads).toEqual([
      "Name",
      "Email",
      "Phone",
      "Payment terms",
      "Notes",
      "Added",
    ]);
    expect(markup).toContain("First line\nSecond line");
    expect(markup).toMatch(
      /Bolt[^]*Acme[^]*sales@acme\.example[^]*—[^]*Net 30[^]*<time/,
    );
  });

  it("shows nothing to someone without access", async () => {
    auth.requireUser.mockRejectedValueOnce(
      new Error("NEXT_HTTP_ERROR_FALLBACK;404"),
    );
    await expect(page()).rejects.toThrow("NEXT_HTTP_ERROR_FALLBACK");
  });

  it("shows a viewer the records without the form when its access is user", async () => {
    const forAll: Entity = { ...suppliersEntity, access: "user" };
    const viewer = { email: "vi@example.com", name: "Vi" };
    auth.requireUser.mockResolvedValueOnce({ ...viewer, level: "viewer" });
    expect(await page(forAll)).not.toContain("<form");
    auth.requireUser.mockResolvedValueOnce({ ...viewer, level: "agent" });
    expect(await page(forAll)).toContain("<form");
  });

  it("asks only for a viewer when its access is user, and has its own main", async () => {
    const forAll: Entity = { ...suppliersEntity, access: "user" };
    await page(forAll);
    expect(auth.requireUser).toHaveBeenCalledWith("/suppliers", "viewer");
    expect(renderToStaticMarkup(<EntityPage entity={forAll} />)).toMatch(
      /^<main/,
    );
    expect(
      renderToStaticMarkup(<EntityPage entity={suppliersEntity} />),
    ).not.toContain("<main");
  });

  it("is linked in the menu and guarded when its access is user", async () => {
    expect(renderToStaticMarkup(await AccountNav())).toMatch(
      /href="\/badges"[^>]*>Badges</,
    );
    expect(isGuardedPath("/badges")).toBe(true);
    expect(isGuardedPath("/badgesx")).toBe(false);
  });
});

describe("submitRecord", () => {
  it("adds a record without the empty fields, so a default applies", async () => {
    const state = await submit({
      name: " Acme ",
      email: "",
      paymentTerms: "",
      notes: "  ",
    });

    const [record] = await listRecords(suppliersEntity);
    expect(record).toMatchObject({
      name: "Acme",
      email: null,
      paymentTerms: "Net 30",
      notes: null,
    });
    expect(state).toEqual({ added: record.id });
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("takes an agent to add to an entity open to employees", async () => {
    const open: Entity = { ...suppliersEntity, plural: "open", access: "user" };
    const list = entities as Entity[]; // Writable in the mock.
    list.push(open);
    auth.requireUser.mockRejectedValueOnce(new Error("refused"));
    try {
      await expect(submit({ name: "Acme" }, "open")).rejects.toThrow("refused");
    } finally {
      list.pop();
    }

    expect(auth.requireUser).toHaveBeenCalledWith("/open", "agent");
  });

  it("gives back what was typed with a message per wrong field, and saves nothing", async () => {
    expect(await submit({ name: "", email: "x" })).toEqual({
      errors: {
        name: "Enter the name.",
        email: "Enter a valid email address.",
      },
      values: { email: "x" },
      added: undefined,
    });
    expect(await listRecords(suppliersEntity)).toEqual([]);
    expect(takeRateLimit).not.toHaveBeenCalled();
  });

  it("says when to try again over the limit, and when the database doesn't answer", async () => {
    vi.mocked(takeRateLimit).mockResolvedValueOnce({
      allowed: false,
      retryAfter: 90,
    });
    expect(await submit({ name: "Acme" })).toMatchObject({
      values: { name: "Acme" },
      formError: "You've added too many records. Try again in 2 minutes.",
    });

    vi.spyOn(console, "error").mockImplementationOnce(() => {});
    vi.mocked(takeRateLimit).mockRejectedValueOnce(
      Object.assign(new Error("secret host"), { code: "ECONNREFUSED" }),
    );
    expect(await submit({ name: "Acme" })).toMatchObject({
      formError: "WorkBot can't save right now. Try again.",
    });
  });

  it("saves nothing for someone without access, or an entity that doesn't exist", async () => {
    auth.requireUser.mockRejectedValueOnce(
      new Error("NEXT_HTTP_ERROR_FALLBACK;404"),
    );
    await expect(submit({ name: "Acme" })).rejects.toThrow("NEXT_HTTP");
    await expect(submit({ name: "Acme" }, "requests")).rejects.toThrow(
      "no such entity",
    );
    expect(await listRecords(suppliersEntity)).toEqual([]);
  });
});

describe("EntityForm", () => {
  it("shows each field's error and what was typed", () => {
    const markup = renderToStaticMarkup(
      <EntityForm
        plural="suppliers"
        submitLabel="Add supplier"
        fields={[
          {
            name: "name",
            label: "Name",
            type: "text",
            required: true,
            maxLength: 200,
          },
          {
            name: "size",
            label: "Size",
            type: "choice",
            options: ["S", "L"],
            maxLength: 1,
          },
        ]}
        initialState={{
          errors: { name: "Enter the name." },
          values: { size: "L" },
        }}
      />,
    );
    expect(markup).toMatch(
      /<p id="field-name-error" role="alert"[^>]*>Enter the name\./,
    );
    expect(markup).toMatch(/aria-describedby="field-name-error"/);
    expect(markup).toMatch(/name="field-size" value="L"/);
  });

  it("starts again once a record is added, and keeps what was typed on an error", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const container = document.body.appendChild(document.createElement("div"));
    const root = createRoot(container);
    await act(async () =>
      root.render(await EntityRecords({ entity: suppliersEntity })),
    );
    const input = (name: string) =>
      container.querySelector<HTMLInputElement>(`[name="field-${name}"]`)!;
    const send = () =>
      act(async () => {
        // happy-dom's requestSubmit() names the form itself as the submitter.
        const event = new Event("submit", { bubbles: true, cancelable: true });
        container.querySelector("form")!.dispatchEvent(event);
      });

    input("email").value = "sales@acme.example";
    await send();
    await vi.waitFor(() =>
      expect(container.textContent).toContain("Enter the name."),
    );
    expect(input("email").value).toBe("sales@acme.example");

    input("name").value = "Acme";
    await send();
    await vi.waitFor(() => expect(input("name").value).toBe(""));
    expect(input("email").value).toBe("");
    expect(container.textContent).not.toContain("Enter the name.");
    expect(await listRecords(suppliersEntity)).toMatchObject([
      { name: "Acme", email: "sales@acme.example" },
    ]);
    await act(async () => root.unmount());
    container.remove();
  });
});
