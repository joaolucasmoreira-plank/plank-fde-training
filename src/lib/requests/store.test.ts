import { beforeEach, describe, expect, it, vi } from "vitest";
import { ZodError } from "zod";

import { notify } from "@/lib/notify";
import { query } from "@/lib/db";
import { schema } from "@/lib/schema";

import {
  createRequest,
  deleteRequest,
  getRequest,
  listRequests,
  openSince,
  updateRequest,
  updateRequestStatus,
} from "./store";
import { workRequestSchema } from "./schemas";

const valid = {
  title: "Badge printer out of labels",
  details: "The printer at reception reports a feed error.",
  team: "it",
  priority: "high",
};

beforeEach(async () => {
  await query("truncate requests cascade");
  await query("truncate shared_tickets");
});

describe("createRequest", () => {
  it("saves a valid request and returns it", async () => {
    const request = await createRequest(valid);

    expect(workRequestSchema.parse(request)).toEqual(request);
    expect(request).toMatchObject(valid);
    expect(await listRequests()).toEqual([request]);
  });

  it("trims the title and details", async () => {
    const request = await createRequest({
      ...valid,
      title: "  Badge printer out of labels \n",
      details: "\t The printer reports a feed error.  ",
    });

    expect(request.title).toBe("Badge printer out of labels");
    expect(request.details).toBe("The printer reports a feed error.");
  });

  it("defaults the team, priority and status", async () => {
    const request = await createRequest({
      title: valid.title,
      details: valid.details,
    });

    expect(request.team).toBe("operations");
    expect(request.priority).toBe("normal");
    expect(request.status).toBe("open");
  });

  it("gives each request its own id and the time it was saved", async () => {
    const before = Date.now();
    const first = await createRequest(valid);
    const second = await createRequest(valid);
    const after = Date.now();

    expect(first.id).not.toBe(second.id);
    const saved = Date.parse(first.createdAt);
    // The database's clock is to the microsecond; ours to the millisecond.
    expect(saved).toBeGreaterThanOrEqual(before - 1);
    expect(saved).toBeLessThanOrEqual(after);
  });

  it.each([
    ["an empty title", { title: "" }],
    ["a whitespace-only title", { title: "   " }],
    ["an empty details", { details: "" }],
    ["a whitespace-only details", { details: "\n\t " }],
    ["a missing title", { title: undefined }],
    ["a title over 120 characters", { title: "a".repeat(121) }],
    ["details over 2,000 characters", { details: "a".repeat(2001) }],
    ["an unknown team", { team: "marketing" }],
    ["an unknown priority", { priority: "critical" }],
  ])("rejects %s and stores nothing", async (_, change) => {
    await expect(createRequest({ ...valid, ...change })).rejects.toThrow(
      ZodError,
    );
    expect(await listRequests()).toEqual([]);
  });

  it("accepts a title of exactly 120 characters once trimmed", async () => {
    const title = "a".repeat(120);

    expect((await createRequest({ ...valid, title: ` ${title} ` })).title).toBe(
      title,
    );
  });

  it("keeps details of 2,000 characters, line breaks and quotes intact", async () => {
    const details = `'; drop table requests; --\n${"é".repeat(1970)}`;

    const request = await createRequest({ ...valid, details });

    expect(request.details).toBe(details);
    expect((await getRequest(request.id))?.details).toBe(details);
  });

  it("ignores a status, id or createdAt sent with the input", async () => {
    const request = await createRequest({
      ...valid,
      status: "done",
      id: "00000000-0000-4000-8000-000000000000",
      createdAt: "1999-01-01T00:00:00.000Z",
    });

    expect(request.status).toBe("open");
    expect(request.id).not.toBe("00000000-0000-4000-8000-000000000000");
    expect(request.createdAt).not.toBe("1999-01-01T00:00:00.000Z");
  });
});

describe("the requests table", () => {
  it("refuses values the schema would refuse, even from raw SQL", async () => {
    await expect(
      query(
        "insert into requests (title, details, team, priority) values ($1, $2, $3, $4)",
        ["Title", "Details", "marketing", "high"],
      ),
    ).rejects.toThrow(/check constraint/);
    await expect(
      query(
        "insert into requests (title, details, team, priority) values ($1, $2, $3, $4)",
        ["", "Details", "it", "high"],
      ),
    ).rejects.toThrow(/check constraint/);
  });
});

describe("listRequests", () => {
  it("starts empty", async () => {
    expect(await listRequests()).toEqual([]);
  });

  it("returns requests newest first", async () => {
    const first = await createRequest({ ...valid, title: "First" });
    const second = await createRequest({ ...valid, title: "Second" });

    expect((await listRequests()).map(({ id }) => id)).toEqual([
      second.id,
      first.id,
    ]);
  });

  it("returns every request, however many there are", async () => {
    await query(
      `insert into requests (title, details, team, priority, created_at)
       select 'Request ' || n, 'Details', 'it', 'high',
         now() - make_interval(secs => 1000 - n)
       from generate_series(1, 1000) as n`,
    );

    const listed = await listRequests();
    expect(listed).toHaveLength(1000);
    expect(listed[0].title).toBe("Request 1000");
    expect(listed.at(-1)?.title).toBe("Request 1");
  });

  it("keeps one database across module reloads", async () => {
    const request = await createRequest(valid);

    vi.resetModules();
    const reloaded = await import("./store");

    expect(await reloaded.listRequests()).toEqual([request]);
  });
});

describe("openSince", () => {
  it("finds the requests open since before a time, oldest first, at most `limit`", async () => {
    const ago = async (title: string, days: number) => {
      const request = await createRequest({ ...valid, title });
      await query(
        `update requests set created_at = now() - make_interval(days => $2) where id = $1`,
        [request.id, days],
      );
      return request;
    };
    await ago("Old", 8);
    await ago("Older", 9);
    await ago("Fresh", 2);
    const done = await ago("Done", 10);
    await updateRequestStatus(done.id, "done");

    const now = new Date();
    expect((await openSince(now)).map(({ title }) => title)).toEqual([
      "Older",
      "Old",
    ]);
    expect((await openSince(now, 1)).map(({ title }) => title)).toEqual([
      "Older",
    ]);
  });

  it("leaves out what a check-in asked about in the 6 days before, before its limit", async () => {
    const now = new Date("2026-12-22T09:00:00Z");
    const day = (ago: number) =>
      new Date(now.getTime() - ago * 24 * 60 * 60 * 1000)
        .toISOString()
        .slice(0, 10);
    const requests = [];
    for (let i = 0; i < 101; i++) {
      const request = await createRequest({ ...valid, title: `R${i}` });
      await query(
        `update requests set created_at = $2::timestamptz where id = $1`,
        [request.id, new Date(now.getTime() - (30 - i / 10) * 864e5)],
      );
      requests.push(request);
    }
    for (const { id } of requests.slice(0, 100)) {
      await notify(
        "team:it",
        "Still needed?",
        `/requests/${id}`,
        `${id}:check-in:${day(1)}`,
      );
    }

    expect((await openSince(now)).map(({ title }) => title)).toEqual(["R100"]);

    // The 7th day after it was asked, a request is due again; today's stays.
    await query("delete from notifications");
    const [first, second] = requests;
    await notify(
      "team:it",
      "Q",
      `/requests/${first.id}`,
      `${first.id}:check-in:${day(6)}`,
    );
    await notify(
      "team:it",
      "Q",
      `/requests/${second.id}`,
      `${second.id}:check-in:${day(7)}`,
    );
    const today = requests[2];
    await notify(
      "team:it",
      "Q",
      `/requests/${today.id}`,
      `${today.id}:check-in:${day(0)}`,
    );
    const titles = (await openSince(now)).map(({ title }) => title);
    expect(titles).not.toContain("R0");
    expect(titles).toContain("R1");
    expect(titles).toContain("R2");
  });
});

describe("getRequest", () => {
  it("returns the request with the given id", async () => {
    await createRequest({ ...valid, title: "Other" });
    const request = await createRequest(valid);

    expect(await getRequest(request.id)).toEqual(request);
  });

  it("returns undefined for an unknown id", async () => {
    await createRequest(valid);

    expect(await getRequest(crypto.randomUUID())).toBeUndefined();
    expect(await getRequest("not-a-uuid")).toBeUndefined();
  });
});

describe("updateRequestStatus", () => {
  it("sets the status and returns the updated request", async () => {
    const other = await createRequest({ ...valid, title: "Other" });
    const request = await createRequest(valid);

    const updated = await updateRequestStatus(request.id, "in_progress");

    expect(updated).toEqual({ ...request, status: "in_progress" });
    expect((await getRequest(request.id))?.status).toBe("in_progress");
    expect((await getRequest(other.id))?.status).toBe("open");
  });

  it("returns undefined and changes nothing for an unknown id", async () => {
    const request = await createRequest(valid);

    expect(
      await updateRequestStatus(crypto.randomUUID(), "done"),
    ).toBeUndefined();
    expect(await updateRequestStatus("not-a-uuid", "done")).toBeUndefined();
    expect(await listRequests()).toEqual([request]);
  });
});

describe("updateRequest", () => {
  const edited = {
    title: " Badge printer fixed? ",
    details: "Still jams on the second label.",
    team: "operations",
    priority: "urgent",
  };

  it("replaces the fields and keeps the id, status and creation time", async () => {
    const request = await createRequest(valid);
    await updateRequestStatus(request.id, "in_progress");

    const updated = await updateRequest(request.id, edited);

    expect(updated).toEqual({
      ...request,
      ...edited,
      title: "Badge printer fixed?",
      status: "in_progress",
    });
    expect(await getRequest(request.id)).toEqual(updated);
  });

  it("returns undefined for an unknown id", async () => {
    await createRequest(valid);

    expect(await updateRequest(crypto.randomUUID(), edited)).toBeUndefined();
    expect(await updateRequest("not-a-uuid", edited)).toBeUndefined();
  });

  it("throws on invalid input and changes nothing", async () => {
    const request = await createRequest(valid);

    await expect(
      updateRequest(request.id, { ...edited, title: "" }),
    ).rejects.toThrow(ZodError);
    expect(await getRequest(request.id)).toEqual(request);
  });
});

describe("deleteRequest", () => {
  it("removes the request and leaves the others", async () => {
    const doomed = await createRequest(valid);
    const kept = await createRequest({ ...valid, title: "Keep me" });

    expect(await deleteRequest(doomed.id)).toEqual(doomed);
    expect(await getRequest(doomed.id)).toBeUndefined();
    expect(await listRequests()).toEqual([kept]);
  });

  it("returns undefined for an unknown or invalid id", async () => {
    await createRequest(valid);

    expect(await deleteRequest(crypto.randomUUID())).toBeUndefined();
    expect(await deleteRequest("not-a-uuid")).toBeUndefined();
    expect(await listRequests()).toHaveLength(1);
  });
});

describe("a request's shared ticket", () => {
  const tickets = () =>
    query(
      `select id, source, title, body, state, assignee, labels, team, link,
         original->>'priority' as priority, changes
       from shared_tickets where source = 'workbot'`,
    );

  it("has the request's fields and team, and follows edits and the status", async () => {
    const { id } = await createRequest(valid);
    const ticket = {
      id: `workbot#${id}`,
      source: "workbot",
      title: valid.title,
      body: valid.details,
      state: "open",
      assignee: null,
      labels: [],
      team: "it",
      link: `/requests/${id}`,
      priority: "high",
      changes: [],
    };
    expect(await tickets()).toEqual([ticket]);

    await updateRequestStatus(id, "in_progress");
    expect(await tickets()).toEqual([ticket]);

    await updateRequestStatus(id, "done");
    await updateRequest(id, { ...valid, title: "New", team: "finance" });
    expect(await tickets()).toEqual([
      { ...ticket, title: "New", team: "finance", state: "closed" },
    ]);
  });

  it("goes when the request is deleted", async () => {
    const { id } = await createRequest(valid);
    await createRequest(valid);

    await deleteRequest(id);

    expect(await tickets()).toHaveLength(1);
    expect(await tickets()).not.toContainEqual(
      expect.objectContaining({ id: `workbot#${id}` }),
    );
  });

  it("is made once for a request from before", async () => {
    await query("drop trigger requests_shared_ticket on requests");
    const { id } = await createRequest(valid);
    expect(await tickets()).toEqual([]);
    const row = () =>
      query("select xmin::text, shared_tickets.* from shared_tickets");

    for (const statement of schema) await query(statement);
    const copied = await row();
    expect(copied).toEqual([
      expect.objectContaining({ id: `workbot#${id}`, team: "it" }),
    ]);

    for (const statement of schema) await query(statement);
    expect(await row()).toEqual(copied);
  });
});
