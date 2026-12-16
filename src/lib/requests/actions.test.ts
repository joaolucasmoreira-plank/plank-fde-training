import type { User } from "@/lib/auth";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { query } from "@/lib/db";
import {
  investigate,
  pageInvestigationTime,
  type Investigation,
} from "@/lib/investigate";
import { costOf } from "@/lib/providers";
import { takeRateLimit } from "@/lib/rate-limit";
import { latestReport, saveReport } from "@/lib/reports";

import {
  changeStatus,
  deleteRequest,
  editRequest,
  investigateRequest,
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
// No model runs: each test says what the investigation gives back.
vi.mock("@/lib/investigate", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/investigate")>()),
  investigate: vi.fn(),
}));
vi.mock("@/lib/chat", () => ({
  chatModel: (size?: "small") => ({ modelId: size ?? "configured" }),
}));
vi.mock("@/lib/reports", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/reports")>();
  return { ...actual, saveReport: vi.fn(actual.saveReport) };
});
vi.mock("next/server", () => ({ connection: async () => {} }));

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
  await query("truncate requests cascade");
  await query("truncate rate_limits");
  redirect.mockClear();
  refresh.mockClear();
  track.mockClear();
  requireUser.mockClear();
  vi.mocked(createRequest).mockClear();
  vi.mocked(updateRequest).mockClear();
  vi.mocked(takeRateLimit).mockClear();
  vi.mocked(investigate).mockReset();
  vi.mocked(saveReport).mockClear();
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
          channel: "form",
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

describe("investigateRequest", () => {
  const finding = { text: "Refunds take 5 days.", source: "customer-refunds" };

  /** What investigate gives back: a report with one finding, for $0.0234. */
  function investigation(text = "The report."): Investigation {
    const usage = { inputTokens: 1, outputTokens: 1, dollars: 0, calls: 1 };
    return {
      text,
      stopped: "done",
      report: text,
      findings: [finding],
      log: [],
      costs: { analyst: usage, knowledge: usage, web: usage },
      total: { ...usage, dollars: 0.0234 },
    } as Investigation;
  }

  it("investigates the title and details, saves the report, tracks its cost and refreshes the page", async () => {
    const request = await createRequest(valid);
    vi.mocked(investigate).mockResolvedValueOnce(investigation());

    expect(await investigateRequest(request.id)).toEqual({});

    expect(investigate).toHaveBeenCalledWith(
      "Badge printer out of labels\n\nThe printer at reception reports a feed error.",
      { analyst: { modelId: "configured" }, specialist: { modelId: "small" } },
      {
        limits: { time: pageInvestigationTime },
        onSpend: expect.any(Function),
      },
    );
    expect(await latestReport(request.id)).toMatchObject({
      question:
        "Badge printer out of labels\n\nThe printer at reception reports a feed error.",
      report: "The report.",
      findings: [finding],
      dollars: 0.0234,
    });
    expect(track).toHaveBeenCalledWith("request_investigated", {
      requestId: request.id,
      team: "it",
      priority: "high",
      status: "open",
      dollars: 0.0234,
    });
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("stops the analyst within the page's maxDuration", () => {
    expect(pageInvestigationTime).toBe(240_000);
  });

  it("saves a new report on each run, the latest one shown", async () => {
    const request = await createRequest(valid);
    vi.mocked(investigate)
      .mockResolvedValueOnce(investigation("First."))
      .mockResolvedValueOnce(investigation("Second."));

    await investigateRequest(request.id);
    await investigateRequest(request.id);

    expect((await latestReport(request.id))?.report).toBe("Second.");
    expect(await query("select 1 from reports")).toHaveLength(2);
  });

  it("keeps the previous report and gives back a message when the investigation fails", async () => {
    const request = await createRequest(valid);
    vi.mocked(investigate).mockResolvedValueOnce(investigation("Kept."));
    await investigateRequest(request.id);
    refresh.mockClear();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(investigate).mockRejectedValueOnce(new Error("overloaded"));

    const state = await investigateRequest(request.id);

    expect(state).toEqual({ error: "The investigation failed. Try again." });
    expect((await latestReport(request.id))?.report).toBe("Kept.");
    expect(refresh).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });

  it("keeps the previous report when the analyst stops before writing one, with the cost still tracked", async () => {
    const request = await createRequest(valid);
    vi.mocked(investigate).mockResolvedValueOnce(investigation("Kept."));
    await investigateRequest(request.id);
    refresh.mockClear();
    track.mockClear();
    vi.mocked(investigate).mockResolvedValueOnce({
      ...investigation(
        "The investigation stopped (time) before a report was written.",
      ),
      stopped: "time",
      report: undefined,
    });

    const state = await investigateRequest(request.id);

    expect(state).toEqual({
      error:
        "The investigation stopped (time) before it wrote a report. Try again.",
    });
    expect((await latestReport(request.id))?.report).toBe("Kept.");
    expect(track).toHaveBeenCalledWith(
      "request_investigated",
      expect.objectContaining({ dollars: 0.0234 }),
    );
    expect(refresh).not.toHaveBeenCalled();
  });

  it("tracks what a run spent before it threw", async () => {
    const request = await createRequest(valid);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(investigate).mockImplementationOnce(
      async (_question, _models, options) => {
        options?.onSpend?.("claude-haiku-5-5", {
          inputTokens: 1_000_000,
          outputTokens: 0,
        });
        throw new Error("overloaded");
      },
    );

    const state = await investigateRequest(request.id);

    expect(state.error).toBe("The investigation failed. Try again.");
    expect(track).toHaveBeenCalledWith("request_investigated", {
      requestId: request.id,
      team: "it",
      priority: "high",
      status: "open",
      dollars: costOf("claude-haiku-5-5", {
        inputTokens: 1_000_000,
        outputTokens: 0,
      }),
    });
    expect(await latestReport(request.id)).toBeUndefined();
    error.mockRestore();
  });

  it("tracks nothing when a run throws before any model answers", async () => {
    const request = await createRequest(valid);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(investigate).mockRejectedValueOnce(new Error("no price"));

    await investigateRequest(request.id);

    expect(track).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it("gives back a message when the report can't be saved, with the cost still tracked", async () => {
    const request = await createRequest(valid);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(investigate).mockResolvedValueOnce(investigation());
    vi.mocked(saveReport).mockRejectedValueOnce(new Error("connection lost"));

    const state = await investigateRequest(request.id);

    expect(state.error).toBe("The investigation failed. Try again.");
    expect(await latestReport(request.id)).toBeUndefined();
    expect(track).toHaveBeenCalledWith(
      "request_investigated",
      expect.objectContaining({ dollars: 0.0234 }),
    );
    error.mockRestore();
  });

  it("refuses the 6th investigation in 10 minutes without running it", async () => {
    const request = await createRequest(valid);
    for (let i = 0; i < 5; i++) {
      vi.mocked(investigate).mockResolvedValueOnce(investigation());
      await investigateRequest(request.id);
    }
    vi.mocked(investigate).mockClear();
    track.mockClear();

    const state = await investigateRequest(request.id);

    expect(state.error).toMatch(
      /^You've run too many investigations\. Try again in \d+ minutes?\.$/,
    );
    expect(investigate).not.toHaveBeenCalled();
    expect(track).not.toHaveBeenCalled();
  });

  it("gives back a message for a request that no longer exists, running nothing", async () => {
    const state = await investigateRequest(
      "5b0c3f1e-6a4d-4a8e-9f2b-1c2d3e4f5a6b",
    );

    expect(state).toEqual({ error: "This request no longer exists." });
    expect(investigate).not.toHaveBeenCalled();
  });

  it("signed out, counts, runs and saves nothing", async () => {
    const request = await createRequest(valid);
    signedOut();

    await expect(investigateRequest(request.id)).rejects.toThrow(
      "NEXT_REDIRECT /sign-in",
    );
    expect(takeRateLimit).not.toHaveBeenCalled();
    expect(investigate).not.toHaveBeenCalled();
    expect(await latestReport(request.id)).toBeUndefined();
  });

  it("refuses an id that isn't a uuid before anything else", async () => {
    await expect(investigateRequest("../admin")).rejects.toThrow(
      "Invalid request id.",
    );
    expect(requireUser).not.toHaveBeenCalled();
  });
});
