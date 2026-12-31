import { createHmac } from "node:crypto";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { InvalidRequestResponse } from "@/app/api/requests/types";
import { customer } from "@/lib/customer";
import { query } from "@/lib/db";
import { asOwner } from "@/lib/test-database";
import * as tickets from "@/lib/tickets";
import { listTickets, saveTickets, ticketOf } from "@/lib/tickets";

import { POST } from "./route";
import {
  PostGithubWebhookResponse,
  RejectedGithubWebhookResponse,
} from "./types";

const secret = "a-test-secret-of-32-characters-or-more";
const env = vi.hoisted(() => ({
  secret: undefined as string | undefined,
  token: undefined as string | undefined,
}));
vi.mock("@/lib/config", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/config")>();
  return {
    ...actual,
    config: {
      ...actual.config,
      get githubWebhookSecret() {
        return env.secret;
      },
      get githubMcpToken() {
        return env.token;
      },
    },
  };
});
vi.mock("@/lib/tickets", { spy: true });
vi.mock("@/lib/customer", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/customer")>();
  return { ...actual, customer: { ...actual.customer } };
});

const source = "acme/tickets";
const issue = {
  number: 1,
  title: "Printer jams",
  body: null,
  state: "open",
  user: { login: "ana", id: 1 },
  assignees: [{ login: "bo", id: 2 }],
  labels: [{ id: 3, name: "finance" }],
  updated_at: "2026-12-28T10:00:00Z",
};
const payload = (change: object = {}) => ({
  action: "edited",
  issue,
  repository: { full_name: "Acme/Tickets" },
  ...change,
});
const sign = (body: string, key = secret) =>
  `sha256=${createHmac("sha256", key).update(body).digest("hex")}`;

const deliver = (
  body: unknown,
  {
    event = "issues",
    signature,
  }: { event?: string; signature?: string | null } = {},
) => {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  const headers = new Headers({
    "Content-Type": "application/json",
    "X-GitHub-Event": event,
  });
  if (signature !== null) {
    headers.set("X-Hub-Signature-256", signature ?? sign(text));
  }
  return POST(
    new Request("http://localhost/api/github-webhook", {
      method: "POST",
      headers,
      body: text,
    }),
  );
};

const copy = () =>
  query("select xmin::text, shared_tickets.* from shared_tickets order by id");

beforeEach(async () => {
  env.secret = secret;
  env.token = "github_pat_test";
  customer.ticketRepository = source;
  await asOwner("truncate shared_tickets, contacts, syncs, ticket_log");
  await query("insert into syncs values ($1, now())", [source]);
  await saveTickets([
    ticketOf({ ...issue, updated_at: "2026-12-28T09:00:00Z" }, source),
  ]);
});

describe("/api/github-webhook", () => {
  it.each([
    ["objects", [{ name: "it" }, { name: "urgent" }]],
    ["names", ["it", "urgent"]],
  ])("saves an issue with its labels as %s", async (_, labels) => {
    const response = await deliver(payload({ issue: { ...issue, labels } }));

    expect(response.status).toBe(200);
    PostGithubWebhookResponse.parse(await response.json());
    expect(await listTickets()).toEqual([
      expect.objectContaining({
        id: "github#1",
        assignee: "bo",
        labels: ["it", "urgent"],
        updatedAt: "2026-12-28T10:00:00Z",
      }),
    ]);
  });

  it.each(["deleted", "transferred"])("drops a %s issue", async (action) => {
    expect((await deliver(payload({ action }))).status).toBe(200);
    expect(await copy()).toEqual([]);
  });

  it("answers 503 when the database doesn't answer, and throws any other error", async () => {
    const log = vi.spyOn(console, "error").mockReturnValue();
    vi.mocked(tickets.receiveIssue).mockRejectedValueOnce(
      Object.assign(new Error("refused"), { code: "ECONNREFUSED" }),
    );
    const response = await deliver(payload());
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: "The database didn't answer",
    });
    log.mockRestore();

    vi.mocked(tickets.receiveIssue).mockRejectedValueOnce(new Error("a bug"));
    await expect(deliver(payload())).rejects.toThrow("a bug");
  });

  describe("changes nothing", () => {
    const unchanged = async (
      send: () => Promise<Response>,
      status: number,
    ): Promise<Response> => {
      const before = await copy();
      const response = await send();
      expect(response.status).toBe(status);
      expect(await copy()).toEqual(before);
      return response;
    };

    it.each([
      ["wrong", sign(JSON.stringify(payload()), "another-secret")],
      ["cut", "sha256=abc"],
      ["missing", null],
      // As many characters as a real one, but more bytes.
      ["not in ASCII", `sha256=${"é".repeat(64)}`],
    ])("for a signature that is %s", async (_, signature) => {
      const response = await unchanged(
        () => deliver(payload(), { signature }),
        401,
      );
      RejectedGithubWebhookResponse.parse(await response.json());
    });

    it("for a body changed after it was signed, before reading it", async () => {
      await unchanged(
        () => deliver("{", { signature: sign("{}"), event: "ping" }),
        401,
      );
    });

    it("for another event, or another repository", async () => {
      await unchanged(() => deliver({ zen: "Hi." }, { event: "ping" }), 204);
      await unchanged(
        () => deliver(payload(), { event: "issue_comment" }),
        204,
      );
      await unchanged(
        () => deliver(payload({ repository: { full_name: "acme/other" } })),
        204,
      );
    });

    it.each([
      ["isn't JSON", "{", []],
      ["names no repository", { action: "edited", issue }, ["repository"]],
      ["has no issue", payload({ issue: undefined }), ["issue"]],
      [
        "has half an issue",
        payload({ issue: { ...issue, title: undefined } }),
        ["issue", "title"],
      ],
    ])("for a body that %s", async (_, body, path) => {
      const response = await unchanged(() => deliver(body), 400);
      const { issues } = InvalidRequestResponse.parse(await response.json());
      expect(issues[0].path).toEqual(path);
    });

    it("for a body over 1 MB", async () => {
      await unchanged(() => deliver("a".repeat(1024 * 1024 + 1)), 413);
    });

    it.each([
      ["the secret", () => (env.secret = undefined)],
      ["a token", () => (env.token = undefined)],
      ["a repository", () => (customer.ticketRepository = undefined)],
    ])("without %s", async (_, remove) => {
      remove();
      await unchanged(() => deliver(payload()), 503);
    });
  });
});
