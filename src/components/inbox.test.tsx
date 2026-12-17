import type { User } from "@/lib/auth";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { Inbox } from "@/components/inbox";
import { query } from "@/lib/db";
import { receive, updateItem } from "@/lib/inbox";
import { notify } from "@/lib/notify";
import { createRequest } from "@/lib/requests/store";

vi.mock("next/server", () => ({ connection: vi.fn(async () => {}) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/inngest/client", () => ({ inngest: { send: vi.fn() } }));

const requireAdmin = vi.hoisted(() =>
  vi.fn<(path: string) => Promise<User>>(async () => ({
    email: "ada@example.com",
    name: "Ada",
    admin: true,
  })),
);
vi.mock("@/lib/auth", () => ({ requireAdmin }));

const render = async () => renderToStaticMarkup(await Inbox());

async function item(name: string, change: Parameters<typeof updateItem>[1]) {
  const { id } = await receive({
    name,
    uploader: "ana@example.com",
    mediaType: "application/pdf",
    data: new Uint8Array([37]),
  });
  if (Object.keys(change).length > 0) await updateItem(id, change);
  return id;
}

/** The markup of the table row for the item with this name. */
const row = (markup: string, name: string) =>
  markup
    .split("<tr")
    .find((part) => part.includes(`>${name}<`))
    ?.split("</tr>")[0];

beforeEach(async () => {
  await query("truncate requests, inbox, notifications cascade");
});

describe("Inbox", () => {
  it("checks the visitor is an admin before reading the inbox", async () => {
    requireAdmin.mockRejectedValueOnce(
      new Error("NEXT_HTTP_ERROR_FALLBACK;404"),
    );
    await item("private.pdf", {});

    await expect(render()).rejects.toThrow("NEXT_HTTP_ERROR_FALLBACK;404");
    expect(requireAdmin).toHaveBeenLastCalledWith("/admin/inbox");
  });

  it("says so when nothing has been uploaded or sent", async () => {
    const markup = await render();

    expect(markup).toContain("Upload documents");
    expect(markup).toContain("No documents yet");
    expect(markup).toContain("Nothing in the outbox yet.");
    expect(markup).toContain("Run the reminders now");
  });

  it("shows each document's kind, status and fields to check, with review buttons and links where they apply", async () => {
    const filed = await createRequest({
      title: "Pay Acme",
      details: "Invoice INV-1",
      team: "finance",
    });
    await item("received.pdf", {});
    await item("waiting.pdf", {
      status: "awaiting_review",
      kind: "invoice",
      data: { total: 2592, dueDate: null },
      review: ["total", "dueDate"],
    });
    await item("filed.pdf", {
      status: "stored",
      kind: "email",
      requestId: filed.id,
    });
    await item("recipe.pdf", { status: "rejected" });

    const markup = await render();

    expect(row(markup, "received.pdf")).toContain("Received");
    const waiting = row(markup, "waiting.pdf")!;
    expect(waiting).toContain("Invoice");
    expect(waiting).toContain("Needs review");
    expect(waiting).toContain("Total:</span> 2,592");
    expect(waiting).toContain("Due date:</span> Not given");
    expect(waiting).toContain(">Approve<");
    expect(waiting).toContain(">Reject<");
    const stored = markup
      .split("<tr")
      .find((part) => part.includes("filed.pdf"))!;
    expect(stored).toContain(`href="/requests/${filed.id}"`);
    expect(stored).toContain("Email");
    expect(stored).toContain("Filed");
    expect(stored).not.toContain("Approve");
    expect(row(markup, "recipe.pdf")).toContain("Rejected");
    expect(markup.match(/>Approve</g)).toHaveLength(1);
  });

  it("lists the outbox with each message's recipient and link", async () => {
    await notify(
      "team:it",
      '"Fix the VPN" has been open since 2026-12-01.',
      "/requests/x",
    );

    const markup = await render();

    expect(markup).toContain("team:it");
    expect(markup).toMatch(/href="\/requests\/x"[^>]*>&quot;Fix the VPN&quot;/);
    expect(markup).not.toContain("Nothing in the outbox yet.");
  });
});
