import type { User } from "@/lib/auth";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { query } from "@/lib/db";
import { takeRateLimit } from "@/lib/rate-limit";

import {
  changeStatus,
  deleteRequest,
  editRequest,
  fileRequest,
  submitRequest,
} from "./actions";
import type { Status } from "./model";
import {
  createRequest,
  getRequest,
  listRequests,
  updateRequest,
} from "./store";

const redirect = vi.hoisted(() =>
  vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT ${url}`);
  }),
);
vi.mock("next/navigation", () => ({ redirect }));

const refresh = vi.hoisted(() => vi.fn());
vi.mock("next/cache", () => ({ refresh }));

const track = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@/lib/analytics", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/analytics")>()),
  track,
}));

// Signed in unless a test says otherwise; src/lib/auth.test.ts tests the check.
const requireUser = vi.hoisted(() =>
  vi.fn<(path: string) => Promise<User>>(async () => ({
    email: "ana@example.com",
    name: "Ana",
    admin: false,
  })),
);
vi.mock("@/lib/auth", () => ({ requireUser }));

// The real store and limiter run on the in-memory database; a test can make
// them fail.
vi.mock("./store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./store")>();
  return {
    ...actual,
    createRequest: vi.fn(actual.createRequest),
    updateRequest: vi.fn(actual.updateRequest),
  };
});
vi.mock("@/lib/rate-limit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/rate-limit")>();
  return { ...actual, takeRateLimit: vi.fn(actual.takeRateLimit) };
});

/** What requireUser does without a session: redirect to sign in. */
function signedOut() {
  requireUser.mockImplementationOnce(async (path: string) => {
    throw new Error(`NEXT_REDIRECT /sign-in?next=${path}`);
  });
}

function form(fields: Record<string, string>) {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}

const valid = {
  title: " Badge printer out of labels ",
  details: "The printer at reception reports a feed error.",
  team: "it",
  priority: "high",
};

beforeEach(async () => {
  await query("truncate requests");
  await query("truncate rate_limits");
  redirect.mockClear();
  refresh.mockClear();
  track.mockClear();
  requireUser.mockClear();
  vi.mocked(createRequest).mockClear();
  vi.mocked(updateRequest).mockClear();
  vi.mocked(takeRateLimit).mockClear();
});

describe("signed out", () => {
  it("submitRequest saves nothing and sends the visit to sign in", async () => {
    signedOut();

    await expect(submitRequest({}, form(valid))).rejects.toThrow(
      "NEXT_REDIRECT /sign-in?next=/requests/new",
    );
    expect(await listRequests()).toEqual([]);
    expect(track).not.toHaveBeenCalled();
  });

  it("changeStatus, editRequest and deleteRequest change nothing", async () => {
    const request = await createRequest({ title: "Keep", details: "Details" });

    signedOut();
    await expect(changeStatus(request.id, "done")).rejects.toThrow(
      "NEXT_REDIRECT /sign-in",
    );
    signedOut();
    await expect(
      editRequest(request.id, {}, form({ ...valid, title: "Changed" })),
    ).rejects.toThrow("NEXT_REDIRECT /sign-in");
    signedOut();
    await expect(deleteRequest(request.id)).rejects.toThrow(
      "NEXT_REDIRECT /sign-in",
    );

    expect(await getRequest(request.id)).toMatchObject({
      title: "Keep",
      status: "open",
    });
    expect(requireUser.mock.calls).toEqual([
      [`/requests/${request.id}`],
      [`/requests/${request.id}/edit`],
      [`/requests/${request.id}`],
    ]);
  });
});

describe("submitRequest", () => {
  it("saves a valid request and redirects to the list", async () => {
    await expect(submitRequest({}, form(valid))).rejects.toThrow(
      "NEXT_REDIRECT /requests",
    );

    expect(redirect).toHaveBeenCalledWith("/requests");
    expect(await listRequests()).toMatchObject([
      { title: "Badge printer out of labels", team: "it", priority: "high" },
    ]);
  });

  it("tracks the new request by its id, team and priority, never its text", async () => {
    await expect(submitRequest({}, form(valid))).rejects.toThrow(
      "NEXT_REDIRECT",
    );

    const [request] = await listRequests();
    expect(track.mock.calls).toEqual([
      [
        "request_submitted",
        {
          requestId: request.id,
          team: "it",
          priority: "high",
          status: "open",
        },
      ],
    ]);
  });

  it("tracks nothing when the form is invalid", async () => {
    await submitRequest({}, form({}));

    expect(track).not.toHaveBeenCalled();
  });

  it("returns a message per invalid field, keeps the values and saves nothing", async () => {
    const values = {
      title: "  ",
      details: "",
      team: "marketing",
      priority: "high",
    };

    const state = await submitRequest({}, form(values));

    expect(state).toEqual({
      errors: {
        title: "Enter a title.",
        details: "Describe what you need.",
        team: "Choose a team.",
      },
      values,
    });
    expect(redirect).not.toHaveBeenCalled();
    expect(await listRequests()).toEqual([]);
  });

  it("refuses a null character in the title or details, which Postgres can't store", async () => {
    const values = {
      ...valid,
      title: "Badge\0printer",
      details: "Feed\0error",
    };

    const state = await submitRequest({}, form(values));

    expect(state).toEqual({
      errors: {
        title: "Remove the null character.",
        details: "Remove the null character.",
      },
      values,
    });
    expect(await listRequests()).toEqual([]);
  });

  it("asks for a title and details when they are missing", async () => {
    const state = await submitRequest({}, form({}));

    expect(state.errors).toEqual({
      title: "Enter a title.",
      details: "Describe what you need.",
    });
  });

  it("counts a CRLF line break as one character", async () => {
    const details = `${"a".repeat(1000)}\r\n${"b".repeat(999)}`;

    await expect(
      submitRequest({}, form({ ...valid, details })),
    ).rejects.toThrow("NEXT_REDIRECT");

    expect((await listRequests())[0].details).toHaveLength(2000);
  });

  it("ignores fields the form doesn't have", async () => {
    const data = form({ ...valid, status: "done", id: "forged" });

    await expect(submitRequest({}, data)).rejects.toThrow("NEXT_REDIRECT");

    expect((await listRequests())[0]).toMatchObject({ status: "open" });
    expect((await listRequests())[0].id).not.toBe("forged");
  });
});

describe("submitRequest rate limit", () => {
  it("refuses the 11th request in 10 minutes, keeps what was typed, saves and tracks nothing", async () => {
    for (let i = 0; i < 10; i++) {
      await expect(submitRequest({}, form(valid))).rejects.toThrow(
        "NEXT_REDIRECT /requests",
      );
    }
    track.mockClear();

    const state = await submitRequest(
      {},
      form({ ...valid, title: "The eleventh" }),
    );

    expect(state.formError).toMatch(
      /^You've filed too many requests\. Try again in \d+ minutes?\.$/,
    );
    expect(state.values).toMatchObject({ title: "The eleventh" });
    expect(await listRequests()).toHaveLength(10);
    expect(track).not.toHaveBeenCalled();
  });

  it("doesn't count a form with mistakes", async () => {
    for (let i = 0; i < 10; i++) {
      await submitRequest({}, form({ ...valid, title: "" }));
    }

    await expect(submitRequest({}, form(valid))).rejects.toThrow(
      "NEXT_REDIRECT /requests",
    );
  });
});

describe("when the database doesn't answer", () => {
  const down = Object.assign(new Error("connect ECONNREFUSED 10.0.0.5:5432"), {
    code: "ECONNREFUSED",
  });
  const message = "WorkBot can't save right now. Try again.";

  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.mocked(console.error).mockRestore();
  });

  it("submitRequest keeps what was typed when the rate limit can't be counted", async () => {
    vi.mocked(takeRateLimit).mockRejectedValueOnce(down);

    const state = await submitRequest({}, form(valid));

    expect(state).toEqual({
      values: { ...valid },
      formError: message,
    });
    expect(createRequest).not.toHaveBeenCalled();
    expect(track).not.toHaveBeenCalled();
    expect(redirect).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledWith(
      "The request form couldn't reach the database:",
      down.message,
    );
  });

  it("submitRequest keeps what was typed when the request can't be saved", async () => {
    vi.mocked(createRequest).mockRejectedValueOnce(down);

    const state = await submitRequest({}, form(valid));

    expect(state).toEqual({ values: { ...valid }, formError: message });
    expect(await listRequests()).toHaveLength(0);
    expect(track).not.toHaveBeenCalled();
    expect(redirect).not.toHaveBeenCalled();
  });

  it("editRequest keeps the changes when they can't be saved", async () => {
    const request = await createRequest(valid);
    vi.mocked(updateRequest).mockRejectedValueOnce(down);

    const state = await editRequest(
      request.id,
      {},
      form({ ...valid, title: "Changed" }),
    );

    expect(state).toEqual({
      values: { ...valid, title: "Changed" },
      formError: message,
    });
    expect((await getRequest(request.id))?.title).toBe(request.title);
    expect(track).not.toHaveBeenCalled();
    expect(redirect).not.toHaveBeenCalled();
  });

  it("still throws any other error, such as a bug in the SQL", async () => {
    const bug = Object.assign(new Error('column "x" does not exist'), {
      severity: "ERROR",
      code: "42703",
    });
    vi.mocked(createRequest).mockRejectedValueOnce(bug);

    await expect(submitRequest({}, form(valid))).rejects.toBe(bug);
    expect(console.error).not.toHaveBeenCalled();
  });
});

describe("fileRequest", () => {
  it("files a valid request, tracks it and stays on the page", async () => {
    expect(await fileRequest(valid)).toEqual({ ok: true });

    const [request] = await listRequests();
    expect(request).toMatchObject({
      title: "Badge printer out of labels",
      team: "it",
      priority: "high",
      status: "open",
    });
    expect(track.mock.calls).toEqual([
      [
        "request_submitted",
        {
          requestId: request.id,
          team: "it",
          priority: "high",
          status: "open",
        },
      ],
    ]);
    expect(redirect).not.toHaveBeenCalled();
  });

  it("defaults the team and priority a generated form leaves out", async () => {
    await fileRequest({ title: "New laptop", details: "Mine broke." });

    expect((await listRequests())[0]).toMatchObject({
      team: "operations",
      priority: "normal",
    });
  });

  it("returns a message per invalid field and files nothing", async () => {
    expect(
      await fileRequest({ title: " ", details: 42, team: "marketing" }),
    ).toEqual({
      ok: false,
      errors: {
        title: "Enter a title.",
        details: "Describe what you need.",
        team: "Choose a team.",
      },
    });
    expect(await listRequests()).toEqual([]);
    expect(takeRateLimit).not.toHaveBeenCalled();
  });

  it.each([null, "a request", ["title"]])(
    "files nothing for params that aren't an object (%j)",
    async (params) => {
      expect(await fileRequest(params)).toMatchObject({ ok: false });
      expect(await listRequests()).toEqual([]);
    },
  );

  it("ignores fields the form doesn't have", async () => {
    await fileRequest({ ...valid, status: "done", id: "forged" });

    expect((await listRequests())[0]).toMatchObject({ status: "open" });
  });

  it("shares the request form's limit: refuses the 11th in 10 minutes", async () => {
    for (let i = 0; i < 10; i++) {
      await expect(submitRequest({}, form(valid))).rejects.toThrow(
        "NEXT_REDIRECT",
      );
    }
    track.mockClear();

    const result = await fileRequest(valid);

    expect(result).toEqual({
      ok: false,
      formError: expect.stringMatching(
        /^You've filed too many requests\. Try again in \d+ minutes?\.$/,
      ),
    });
    expect(await listRequests()).toHaveLength(10);
    expect(track).not.toHaveBeenCalled();
  });

  it("says WorkBot can't save when the database doesn't answer", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(createRequest).mockRejectedValueOnce(
      Object.assign(new Error("connect ECONNREFUSED 10.0.0.5:5432"), {
        code: "ECONNREFUSED",
      }),
    );

    expect(await fileRequest(valid)).toEqual({
      ok: false,
      formError: "WorkBot can't save right now. Try again.",
    });
    expect(track).not.toHaveBeenCalled();
    vi.mocked(console.error).mockRestore();
  });

  it("files nothing when signed out", async () => {
    signedOut();

    await expect(fileRequest(valid)).rejects.toThrow(
      "NEXT_REDIRECT /sign-in?next=/dashboards",
    );
    expect(await listRequests()).toEqual([]);
  });
});

describe("changeStatus", () => {
  it("moves the request to the new status and refreshes the page", async () => {
    const request = await createRequest(valid);

    await changeStatus(request.id, "in_progress");

    expect((await getRequest(request.id))?.status).toBe("in_progress");
    expect(refresh).toHaveBeenCalledOnce();
    expect(track.mock.calls).toEqual([
      [
        "request_status_changed",
        {
          requestId: request.id,
          team: "it",
          priority: "high",
          status: "in_progress",
        },
      ],
    ]);
  });

  it("can move a request back to open", async () => {
    const request = await createRequest(valid);
    await changeStatus(request.id, "done");

    await changeStatus(request.id, "open");

    expect((await getRequest(request.id))?.status).toBe("open");
  });

  it("refreshes without changing anything for an unknown id", async () => {
    const request = await createRequest(valid);

    await changeStatus(crypto.randomUUID(), "done");

    expect(await listRequests()).toEqual([request]);
    expect(refresh).toHaveBeenCalledOnce();
    expect(track).not.toHaveBeenCalled();
  });

  it("rejects an unknown status and changes nothing", async () => {
    const request = await createRequest(valid);

    await expect(changeStatus(request.id, "closed" as Status)).rejects.toThrow(
      "Invalid status change.",
    );

    expect((await getRequest(request.id))?.status).toBe("open");
    expect(refresh).not.toHaveBeenCalled();
  });

  it("rejects an id that isn't a UUID", async () => {
    await expect(changeStatus("not-a-uuid", "done")).rejects.toThrow(
      "Invalid status change.",
    );

    expect(refresh).not.toHaveBeenCalled();
  });
});

describe("editRequest", () => {
  const edited = {
    title: " Badge printer still jams ",
    details: "Now on the second label.",
    team: "operations",
    priority: "urgent",
  };

  it("saves the changes and opens the request", async () => {
    const request = await createRequest(valid);
    await changeStatus(request.id, "done");

    await expect(editRequest(request.id, {}, form(edited))).rejects.toThrow(
      `NEXT_REDIRECT /requests/${request.id}`,
    );

    expect(await getRequest(request.id)).toEqual({
      ...request,
      ...edited,
      title: "Badge printer still jams",
      status: "done",
    });
  });

  it("tracks the edited request by its id and its new choices, never its text", async () => {
    const request = await createRequest(valid);
    await changeStatus(request.id, "done");
    track.mockClear();

    await expect(editRequest(request.id, {}, form(edited))).rejects.toThrow(
      "NEXT_REDIRECT",
    );

    expect(track.mock.calls).toEqual([
      [
        "request_edited",
        {
          requestId: request.id,
          team: "operations",
          priority: "urgent",
          status: "done",
        },
      ],
    ]);
  });

  it("tracks nothing for a request that's gone", async () => {
    await expect(
      editRequest(crypto.randomUUID(), {}, form(edited)),
    ).rejects.toThrow("NEXT_REDIRECT");

    expect(track).not.toHaveBeenCalled();
  });

  it("returns a message per invalid field and changes nothing", async () => {
    const request = await createRequest(valid);
    const values = { ...edited, details: " " };

    const state = await editRequest(request.id, {}, form(values));

    expect(state).toEqual({
      errors: { details: "Describe what you need." },
      values,
    });
    expect(redirect).not.toHaveBeenCalled();
    expect(track).not.toHaveBeenCalled();
    expect(await getRequest(request.id)).toEqual(request);
  });

  it("refuses a null character in the details and changes nothing", async () => {
    const request = await createRequest(valid);
    const values = { ...edited, details: "Now\0on the second label." };

    const state = await editRequest(request.id, {}, form(values));

    expect(state).toEqual({
      errors: { details: "Remove the null character." },
      values,
    });
    expect(await getRequest(request.id)).toEqual(request);
  });

  it("ignores fields the form doesn't have", async () => {
    const request = await createRequest(valid);
    const data = form({ ...edited, status: "done", createdAt: "2000-01-01" });

    await expect(editRequest(request.id, {}, data)).rejects.toThrow(
      "NEXT_REDIRECT",
    );

    expect(await getRequest(request.id)).toMatchObject({
      status: "open",
      createdAt: request.createdAt,
    });
  });

  it("rejects an id that isn't a UUID", async () => {
    await expect(editRequest("not-a-uuid", {}, form(edited))).rejects.toThrow(
      "Invalid request id.",
    );

    expect(redirect).not.toHaveBeenCalled();
  });
});

describe("deleteRequest", () => {
  it("deletes the request and redirects to the list", async () => {
    const doomed = await createRequest(valid);
    const kept = await createRequest({ ...valid, title: "Keep me" });

    await expect(deleteRequest(doomed.id)).rejects.toThrow(
      "NEXT_REDIRECT /requests",
    );

    expect(await getRequest(doomed.id)).toBeUndefined();
    expect(await listRequests()).toEqual([kept]);
  });

  it("tracks the deleted request by its id, team and last status", async () => {
    const request = await createRequest(valid);
    await changeStatus(request.id, "in_progress");
    track.mockClear();

    await expect(deleteRequest(request.id)).rejects.toThrow("NEXT_REDIRECT");

    expect(track.mock.calls).toEqual([
      [
        "request_deleted",
        {
          requestId: request.id,
          team: "it",
          priority: "high",
          status: "in_progress",
        },
      ],
    ]);
  });

  it("still redirects to the list when the request is already gone", async () => {
    await expect(deleteRequest(crypto.randomUUID())).rejects.toThrow(
      "NEXT_REDIRECT /requests",
    );
    expect(track).not.toHaveBeenCalled();
  });

  it("rejects an id that isn't a UUID and deletes nothing", async () => {
    await createRequest(valid);

    await expect(deleteRequest("1 or 1=1")).rejects.toThrow(
      "Invalid request id.",
    );

    expect(redirect).not.toHaveBeenCalled();
    expect(await listRequests()).toHaveLength(1);
  });
});
