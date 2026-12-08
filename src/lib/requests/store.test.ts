import { beforeEach, describe, expect, it, vi } from "vitest";
import { ZodError } from "zod";

import { requestSchema } from "./schema";
import {
  MAX_REQUESTS,
  createRequest,
  getRequest,
  listRequests,
  updateRequest,
  updateRequestStatus,
} from "./store";

const valid = {
  title: "Badge printer out of labels",
  details: "The printer at reception reports a feed error.",
  team: "it",
  priority: "high",
};

beforeEach(() => {
  delete (globalThis as { workbotRequests?: unknown }).workbotRequests;
});

describe("createRequest", () => {
  it("saves a valid request and returns it", () => {
    const request = createRequest(valid);

    expect(requestSchema.parse(request)).toEqual(request);
    expect(request).toMatchObject(valid);
    expect(listRequests()).toEqual([request]);
  });

  it("trims the title and details", () => {
    const request = createRequest({
      ...valid,
      title: "  Badge printer out of labels \n",
      details: "\t The printer reports a feed error.  ",
    });

    expect(request.title).toBe("Badge printer out of labels");
    expect(request.details).toBe("The printer reports a feed error.");
  });

  it("defaults the team, priority and status", () => {
    const request = createRequest({
      title: valid.title,
      details: valid.details,
    });

    expect(request.team).toBe("operations");
    expect(request.priority).toBe("normal");
    expect(request.status).toBe("open");
  });

  it("gives each request its own id and a creation time", () => {
    vi.useFakeTimers({ now: new Date("2026-10-25T09:30:00.000Z") });
    try {
      const first = createRequest(valid);
      const second = createRequest(valid);

      expect(first.id).not.toBe(second.id);
      expect(first.createdAt).toBe("2026-10-25T09:30:00.000Z");
    } finally {
      vi.useRealTimers();
    }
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
  ])("rejects %s and stores nothing", (_, change) => {
    expect(() => createRequest({ ...valid, ...change })).toThrow(ZodError);
    expect(listRequests()).toEqual([]);
  });

  it("accepts a title of exactly 120 characters once trimmed", () => {
    const title = "a".repeat(120);

    expect(createRequest({ ...valid, title: ` ${title} ` }).title).toBe(title);
  });

  it("ignores a status, id or createdAt sent with the input", () => {
    const request = createRequest({
      ...valid,
      status: "done",
      id: "not-a-uuid",
      createdAt: "1999-01-01T00:00:00.000Z",
    });

    expect(request.status).toBe("open");
    expect(request.id).not.toBe("not-a-uuid");
    expect(request.createdAt).not.toBe("1999-01-01T00:00:00.000Z");
  });
});

describe("listRequests", () => {
  it("starts empty", () => {
    expect(listRequests()).toEqual([]);
  });

  it("returns requests newest first", () => {
    const first = createRequest({ ...valid, title: "First" });
    const second = createRequest({ ...valid, title: "Second" });

    expect(listRequests().map(({ id }) => id)).toEqual([second.id, first.id]);
  });

  it("returns copies, so callers can't change the store", () => {
    createRequest(valid);

    const listed = listRequests();
    listed[0].title = "Changed";
    listed.pop();

    expect(listRequests()).toHaveLength(1);
    expect(listRequests()[0].title).toBe(valid.title);
  });

  it(`keeps only the newest ${MAX_REQUESTS} requests`, () => {
    for (let i = 1; i <= MAX_REQUESTS + 2; i++) {
      createRequest({ ...valid, title: `Request ${i}` });
    }

    const listed = listRequests();
    expect(listed).toHaveLength(MAX_REQUESTS);
    expect(listed[0].title).toBe(`Request ${MAX_REQUESTS + 2}`);
    expect(listed.at(-1)?.title).toBe("Request 3");
  });

  it("shares the list through globalThis across module reloads", async () => {
    const request = createRequest(valid);

    vi.resetModules();
    const reloaded = await import("./store");

    expect(reloaded.listRequests()).toEqual([request]);
  });
});

describe("getRequest", () => {
  it("returns the request with the given id", () => {
    createRequest({ ...valid, title: "Other" });
    const request = createRequest(valid);

    expect(getRequest(request.id)).toEqual(request);
  });

  it("returns undefined for an unknown id", () => {
    createRequest(valid);

    expect(getRequest(crypto.randomUUID())).toBeUndefined();
    expect(getRequest("not-a-uuid")).toBeUndefined();
  });

  it("returns a copy, so callers can't change the store", () => {
    const request = createRequest(valid);

    const found = getRequest(request.id);
    if (found) found.title = "Changed";

    expect(getRequest(request.id)?.title).toBe(valid.title);
  });
});

describe("updateRequestStatus", () => {
  it("sets the status and returns the updated request", () => {
    const other = createRequest({ ...valid, title: "Other" });
    const request = createRequest(valid);

    const updated = updateRequestStatus(request.id, "in_progress");

    expect(updated).toEqual({ ...request, status: "in_progress" });
    expect(getRequest(request.id)?.status).toBe("in_progress");
    expect(getRequest(other.id)?.status).toBe("open");
  });

  it("returns undefined and changes nothing for an unknown id", () => {
    const request = createRequest(valid);

    expect(updateRequestStatus(crypto.randomUUID(), "done")).toBeUndefined();
    expect(listRequests()).toEqual([request]);
  });

  it("returns a copy, so callers can't change the store", () => {
    const request = createRequest(valid);

    const updated = updateRequestStatus(request.id, "done");
    if (updated) updated.status = "open";

    expect(getRequest(request.id)?.status).toBe("done");
  });
});

describe("updateRequest", () => {
  const edited = {
    title: " Badge printer fixed? ",
    details: "Still jams on the second label.",
    team: "operations",
    priority: "urgent",
  };

  it("replaces the fields and keeps the id, status and creation time", () => {
    const request = createRequest(valid);
    updateRequestStatus(request.id, "in_progress");

    const updated = updateRequest(request.id, edited);

    expect(updated).toEqual({
      ...request,
      ...edited,
      title: "Badge printer fixed?",
      status: "in_progress",
    });
    expect(getRequest(request.id)).toEqual(updated);
  });

  it("returns undefined for an unknown id", () => {
    createRequest(valid);

    expect(updateRequest(crypto.randomUUID(), edited)).toBeUndefined();
  });

  it("throws on invalid input and changes nothing", () => {
    const request = createRequest(valid);

    expect(() => updateRequest(request.id, { ...edited, title: "" })).toThrow(
      ZodError,
    );
    expect(getRequest(request.id)).toEqual(request);
  });
});
