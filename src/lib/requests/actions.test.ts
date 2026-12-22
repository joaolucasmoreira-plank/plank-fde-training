import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import type { User } from "@/lib/auth";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";

import { modelFor } from "@/lib/routing";
import { query } from "@/lib/db";
import { ingest } from "@/lib/documents";
import { BadAnswerError, UnfitDocumentError } from "@/lib/extract";
import {
  investigate,
  pageInvestigationTime,
  type Investigation,
} from "@/lib/investigate";
import { costOf } from "@/lib/providers";
import { recordingLimit, takeRateLimit } from "@/lib/rate-limit";
import { getRecording, listRecordings, saveRecording } from "@/lib/recordings";
import { latestReport, saveReport } from "@/lib/reports";
import {
  askRecording,
  describeFrames,
  ffmpeg,
  pageRecordingTime,
  summarize,
  type Frame,
} from "@/lib/video";

import {
  askAboutRecording,
  attachRecording,
  changeStatus,
  deleteRequest,
  editRequest,
  investigateRequest,
  submitDocument,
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
vi.mock("@/lib/routing", () => ({
  modelFor: vi.fn((task: string) => ({ modelId: task })),
}));
vi.mock("@/lib/recordings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/recordings")>();
  return { ...actual, saveRecording: vi.fn(actual.saveRecording) };
});
vi.mock("@/lib/reports", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/reports")>();
  return { ...actual, saveReport: vi.fn(actual.saveReport) };
});
vi.mock("next/server", () => ({ connection: async () => {} }));
// ffmpeg runs for real; the model calls give back what each test says.
vi.mock("@/lib/video", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/video")>()),
  describeFrames: vi.fn(),
  summarize: vi.fn(),
  askRecording: vi.fn(),
}));
// The real file system, with each temporary folder made remembered.
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, mkdtemp: vi.fn(actual.mkdtemp), rm: vi.fn(actual.rm) };
});

// No model reads a document: each test says what ingest gives back.
vi.mock("@/lib/documents", () => ({ ingest: vi.fn() }));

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
  vi.mocked(mkdtemp).mockClear();
  vi.mocked(describeFrames).mockReset();
  vi.mocked(summarize).mockReset();
  vi.mocked(askRecording).mockReset();
  vi.mocked(ingest).mockReset();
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
      { analyst: { modelId: "research" }, specialist: { modelId: "read" } },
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

describe("attachRecording", () => {
  let dir: string;
  let video: Buffer;

  beforeAll(() => {
    dir = mkdtempSync(path.join(tmpdir(), "attach-test-"));
    const file = path.join(dir, "five.mp4");
    execFileSync(ffmpeg, [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "testsrc=duration=5:size=160x90:rate=10",
      "-pix_fmt",
      "yuv420p",
      file,
    ]);
    video = readFileSync(file);
  });

  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  function upload(bytes: Buffer, name = "walk.mp4") {
    const data = new FormData();
    data.set("recording", new File([new Uint8Array(bytes)], name));
    return data;
  }

  /** The temporary folder the last attach made. */
  async function lastFolder() {
    const made = vi.mocked(mkdtemp).mock.results.at(-1);
    return made ? ((await made.value) as string) : undefined;
  }

  const perCall = { inputTokens: 1000, outputTokens: 100 };
  const callCost = costOf("claude-haiku-5-5", perCall);

  /** 2 describe calls answer, on a model with a price. */
  function described() {
    vi.mocked(modelFor).mockReturnValueOnce({
      modelId: "claude-haiku-5-5",
    } as ReturnType<typeof modelFor>);
    vi.mocked(describeFrames).mockImplementationOnce(
      async (frames: Frame[], _model, spent) => {
        spent.push(perCall, perCall);
        return frames.map((frame) => ({ at: frame.at, text: "Test pattern" }));
      },
    );
  }

  /** 2 describe calls and the summary answer. */
  function scripted() {
    described();
    vi.mocked(summarize).mockImplementationOnce(
      async (_scenes, _model, spent) => {
        spent.push(perCall);
        return [{ from: 0, to: 4, text: "Test pattern" }];
      },
    );
  }

  /** Swaps the 240-second deadline for one that fires when the test says. */
  function controlDeadline() {
    const stop = new AbortController();
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    const spy = vi
      .spyOn(AbortSignal, "timeout")
      .mockImplementation((ms) =>
        ms === pageRecordingTime ? stop.signal : timeout(ms),
      );
    onTestFinished(() => spy.mockRestore());
    return () => stop.abort(new DOMException("Too long", "TimeoutError"));
  }

  /** A model call that ends only when its signal fires. */
  const never = (signal?: AbortSignal) =>
    new Promise<never>((_, reject) =>
      signal?.addEventListener("abort", () => reject(signal.reason)),
    );

  function silenceErrors() {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    onTestFinished(() => spy.mockRestore());
  }

  /** The one event of a run that failed after `calls` model calls answered. */
  const failedAfter = (calls: number, requestId: string) => [
    [
      "recording_failed",
      {
        requestId,
        team: "it",
        priority: "high",
        status: "open",
        seconds: 5,
        dollars: expect.closeTo(calls * callCost, 10),
      },
    ],
  ];

  it("reads the video's frames into a timeline, saves it, tracks the length and dollars, refreshes and removes its folder", async () => {
    const request = await createRequest(valid);
    scripted();

    expect(await attachRecording(request.id, {}, upload(video))).toEqual({});

    const frames = vi.mocked(describeFrames).mock.calls[0][0];
    expect(frames.map((frame) => frame.at)).toEqual([0, 2, 4]);
    const [listed] = await listRecordings(request.id);
    const recording = await getRecording(listed.id);
    expect(recording).toMatchObject({
      name: "walk.mp4",
      seconds: 5,
      scenes: [
        { at: 0, text: "Test pattern" },
        { at: 2, text: "Test pattern" },
        { at: 4, text: "Test pattern" },
      ],
      summary: [{ from: 0, to: 4, text: "Test pattern" }],
    });
    expect(track).toHaveBeenCalledWith("recording_attached", {
      requestId: request.id,
      team: "it",
      priority: "high",
      status: "open",
      seconds: 5,
      dollars: expect.closeTo(3 * callCost, 10),
    });
    expect(callCost).toBeGreaterThan(0);
    expect(track).toHaveBeenCalledOnce();
    expect(refresh).toHaveBeenCalledOnce();
    expect(existsSync((await lastFolder())!)).toBe(false);
  });

  it("says a file that isn't a video can't be read, saves nothing and removes its folder", async () => {
    const request = await createRequest(valid);
    vi.spyOn(console, "error").mockImplementation(() => {});

    expect(
      await attachRecording(
        request.id,
        {},
        upload(Buffer.from("not a video"), "notes.mp4"),
      ),
    ).toEqual({ error: "WorkBot couldn't read this file as a video." });

    expect(describeFrames).not.toHaveBeenCalled();
    expect(await listRecordings(request.id)).toEqual([]);
    expect(existsSync((await lastFolder())!)).toBe(false);
    expect(refresh).not.toHaveBeenCalled();
    vi.mocked(console.error).mockRestore();
  });

  it("removes its folder and saves nothing when the model fails", async () => {
    const request = await createRequest(valid);
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(describeFrames).mockRejectedValueOnce(new Error("overloaded"));

    expect(await attachRecording(request.id, {}, upload(video))).toEqual({
      error: "WorkBot couldn't read the recording. Try again.",
    });

    expect(await listRecordings(request.id)).toEqual([]);
    expect(track).not.toHaveBeenCalled();
    expect(existsSync((await lastFolder())!)).toBe(false);
    vi.mocked(console.error).mockRestore();
  });

  it("says the recording took too long when the model never answers, saves nothing and removes its folder", async () => {
    const request = await createRequest(valid);
    silenceErrors();
    const fire = controlDeadline();
    vi.mocked(describeFrames).mockImplementationOnce(
      (_frames, _model, _spent, { signal } = {}) => {
        setTimeout(fire, 10);
        return never(signal);
      },
    );

    expect(await attachRecording(request.id, {}, upload(video))).toEqual({
      error: "That recording took too long to read.",
    });

    expect(await listRecordings(request.id)).toEqual([]);
    // No call answered, so there are no dollars to count.
    expect(track).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
    expect(existsSync((await lastFolder())!)).toBe(false);
  });

  it("says the recording took too long, not that it isn't a video, when the deadline stops ffmpeg", async () => {
    const request = await createRequest(valid);
    silenceErrors();
    const fire = controlDeadline();
    fire();

    expect(await attachRecording(request.id, {}, upload(video))).toEqual({
      error: "That recording took too long to read.",
    });

    expect(describeFrames).not.toHaveBeenCalled();
    expect(track).not.toHaveBeenCalled();
    expect(existsSync((await lastFolder())!)).toBe(false);
  });

  it("counts the calls that answered before the deadline", async () => {
    const request = await createRequest(valid);
    silenceErrors();
    const fire = controlDeadline();
    described();
    vi.mocked(summarize).mockImplementationOnce(
      (_scenes, _model, _spent, { signal } = {}) => {
        setTimeout(fire, 10);
        return never(signal);
      },
    );

    expect(await attachRecording(request.id, {}, upload(video))).toEqual({
      error: "That recording took too long to read.",
    });

    expect(await listRecordings(request.id)).toEqual([]);
    expect(track.mock.calls).toEqual(failedAfter(2, request.id));
  });

  it("tracks a run that fails partway as failed, with its seconds and dollars", async () => {
    const request = await createRequest(valid);
    silenceErrors();
    described();
    vi.mocked(summarize).mockRejectedValueOnce(new Error("overloaded"));

    expect(await attachRecording(request.id, {}, upload(video))).toEqual({
      error: "WorkBot couldn't read the recording. Try again.",
    });

    expect(track.mock.calls).toEqual(failedAfter(2, request.id));
  });

  it("tracks a failed save as failed, without blaming a deadline that fires after reading", async () => {
    const request = await createRequest(valid);
    silenceErrors();
    const fire = controlDeadline();
    scripted();
    vi.mocked(saveRecording).mockImplementationOnce(async () => {
      fire();
      throw new Error("connection lost");
    });

    expect(await attachRecording(request.id, {}, upload(video))).toEqual({
      error: "WorkBot couldn't read the recording. Try again.",
    });

    expect(track.mock.calls).toEqual(failedAfter(3, request.id));
  });

  it("shows a saved recording and logs the reason when tracking it fails", async () => {
    const request = await createRequest(valid);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    onTestFinished(() => log.mockRestore());
    scripted();
    track.mockRejectedValueOnce(new Error("analytics down"));

    expect(await attachRecording(request.id, {}, upload(video))).toEqual({});

    expect(await listRecordings(request.id)).toHaveLength(1);
    expect(refresh).toHaveBeenCalledOnce();
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining(request.id),
      expect.stringContaining("analytics down"),
    );
    expect(existsSync((await lastFolder())!)).toBe(false);
  });

  it("shows a saved recording and logs the reason when removing its folder fails", async () => {
    const request = await createRequest(valid);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    onTestFinished(() => log.mockRestore());
    scripted();
    vi.mocked(rm).mockRejectedValueOnce(new Error("folder is busy"));

    expect(await attachRecording(request.id, {}, upload(video))).toEqual({});

    expect(await listRecordings(request.id)).toHaveLength(1);
    expect(refresh).toHaveBeenCalledOnce();
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining(request.id),
      expect.stringContaining("folder is busy"),
    );
    // Clean up what the failed removal left.
    rmSync((await lastFolder())!, { recursive: true, force: true });
  });

  it("gives the first failure's message when tracking the failure fails too", async () => {
    const request = await createRequest(valid);
    silenceErrors();
    const fire = controlDeadline();
    described();
    vi.mocked(summarize).mockImplementationOnce(
      (_scenes, _model, _spent, { signal } = {}) => {
        setTimeout(fire, 10);
        return never(signal);
      },
    );
    track.mockRejectedValueOnce(new Error("analytics down"));

    expect(await attachRecording(request.id, {}, upload(video))).toEqual({
      error: "That recording took too long to read.",
    });

    expect(await listRecordings(request.id)).toEqual([]);
    expect(refresh).not.toHaveBeenCalled();
  });

  it("refuses an empty or missing file, and one over 4 MB, before any work", async () => {
    const request = await createRequest(valid);

    expect(await attachRecording(request.id, {}, new FormData())).toEqual({
      error: "Choose a video to attach.",
    });
    expect(
      await attachRecording(request.id, {}, upload(Buffer.alloc(0))),
    ).toEqual({ error: "Choose a video to attach." });
    expect(
      await attachRecording(
        request.id,
        {},
        upload(Buffer.alloc(4 * 1024 * 1024 + 1)),
      ),
    ).toEqual({ error: "That recording is over 4 MB. Attach a shorter one." });

    expect(takeRateLimit).not.toHaveBeenCalled();
    expect(mkdtemp).not.toHaveBeenCalled();
  });

  it("counts 5 recordings every 10 minutes", () => {
    expect(recordingLimit).toMatchObject({ limit: 5, windowSeconds: 600 });
  });

  it("after 5 recordings, says when to try again before reading", async () => {
    const request = await createRequest(valid);
    for (let i = 0; i < 5; i++) {
      await takeRateLimit(recordingLimit, "ana@example.com");
    }

    const state = await attachRecording(request.id, {}, upload(video));

    expect(state.error).toMatch(
      /^You've attached too many recordings\. Try again in \d+ minutes?\.$/,
    );
    expect(mkdtemp).not.toHaveBeenCalled();
  });

  it("says when the request no longer exists", async () => {
    expect(
      await attachRecording(crypto.randomUUID(), {}, upload(video)),
    ).toEqual({ error: "This request no longer exists." });
    expect(mkdtemp).not.toHaveBeenCalled();
  });

  it("rejects an id that isn't one, and sends a signed-out visit to sign in", async () => {
    await expect(attachRecording("1", {}, upload(video))).rejects.toThrow(
      "Invalid request id.",
    );
    const request = await createRequest(valid);
    signedOut();
    await expect(
      attachRecording(request.id, {}, upload(video)),
    ).rejects.toThrow(`NEXT_REDIRECT /sign-in?next=/requests/${request.id}`);
    expect(mkdtemp).not.toHaveBeenCalled();
  });
});

describe("askAboutRecording", () => {
  const scenes = [
    { at: 0, text: "Login page" },
    { at: 2, text: "Refund form with an error" },
  ];

  async function recordingId() {
    const request = await createRequest(valid);
    const saved = await saveRecording(request.id, {
      name: "walk.mp4",
      seconds: 3,
      scenes,
      summary: [
        { from: 0, to: 0, text: "Login page" },
        { from: 2, to: 2, text: "Refund form with an error" },
      ],
    });
    return saved.id;
  }

  it("answers from the saved notes, without the video", async () => {
    const id = await recordingId();
    vi.mocked(askRecording).mockResolvedValueOnce(
      "The error shows at 0:02, on the refund form.",
    );

    expect(
      await askAboutRecording(
        id,
        {},
        form({ question: " When's the error? " }),
      ),
    ).toEqual({
      question: "When's the error?",
      answer: "The error shows at 0:02, on the refund form.",
    });
    expect(askRecording).toHaveBeenCalledWith(
      scenes,
      "When's the error?",
      { modelId: "read" },
      [],
    );
  });

  it("refuses a blank question or one over 500 characters without a model call", async () => {
    const id = await recordingId();

    for (const question of ["  ", "x".repeat(501)]) {
      expect(await askAboutRecording(id, {}, form({ question }))).toEqual({
        error: "Ask a question of up to 500 characters.",
      });
    }
    expect(askRecording).not.toHaveBeenCalled();
  });

  it("says when the recording no longer exists, or the model fails", async () => {
    expect(
      await askAboutRecording(crypto.randomUUID(), {}, form({ question: "Q" })),
    ).toEqual({ error: "This recording no longer exists." });

    const id = await recordingId();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(askRecording).mockRejectedValueOnce(new Error("overloaded"));
    expect(await askAboutRecording(id, {}, form({ question: "Q" }))).toEqual({
      question: "Q",
      error: "WorkBot couldn't answer. Try again.",
    });
    vi.mocked(console.error).mockRestore();
  });

  it("sends a signed-out visit to sign in without answering", async () => {
    const id = await recordingId();
    signedOut();

    await expect(
      askAboutRecording(id, {}, form({ question: "Q" })),
    ).rejects.toThrow("NEXT_REDIRECT");
    expect(askRecording).not.toHaveBeenCalled();
  });
});

describe("submitDocument", () => {
  /** A form with `data` uploaded under `document` as a file of this type. */
  function document(data: BlobPart, type = "application/pdf") {
    const sent = new FormData();
    sent.set("document", new File([data], "acme-INV-4471.pdf", { type }));
    return sent;
  }

  /** What ingest gives back when it files the request for real. */
  async function filed() {
    const request = await createRequest({
      title: "Pay Acme Supplies Co. invoice INV-4471, USD 1,551.35",
      details: "Due 2026-10-31.",
      team: "finance",
    });
    vi.mocked(ingest).mockResolvedValueOnce({
      request,
      document: {} as Awaited<ReturnType<typeof ingest>>["document"],
    });
    return request;
  }

  it("reads the file on the triage and extract models, tracks the filing and opens the request", async () => {
    const request = await filed();

    await expect(submitDocument({}, document("%PDF-1.7"))).rejects.toThrow(
      `NEXT_REDIRECT /requests/${request.id}`,
    );

    const [source, name, model] = vi.mocked(ingest).mock.calls[0];
    expect(source).toMatchObject({
      kind: "file",
      mediaType: "application/pdf",
    });
    expect(
      new TextDecoder().decode((source as { data: Uint8Array }).data),
    ).toBe("%PDF-1.7");
    expect(name).toBe("acme-INV-4471.pdf");
    expect(model).toEqual({
      triage: { modelId: "triage" },
      extract: { modelId: "extract" },
    });
    expect(track).toHaveBeenCalledWith(
      "request_submitted",
      expect.objectContaining({ team: "finance", channel: "document" }),
    );
    expect(takeRateLimit).toHaveBeenCalledOnce();
  });

  it("refuses a missing file, another type, and one over 4 MB, before any work", async () => {
    expect(await submitDocument({}, new FormData())).toEqual({
      error: "Choose a document to file.",
    });
    expect(await submitDocument({}, document("<html>", "text/html"))).toEqual({
      error: "Choose a PDF, or a PNG, JPEG or WebP image.",
    });
    expect(
      await submitDocument({}, document(new Uint8Array(4 * 1024 * 1024 + 1))),
    ).toEqual({ error: "That file is over 4 MB. Choose a smaller one." });

    expect(takeRateLimit).not.toHaveBeenCalled();
    expect(ingest).not.toHaveBeenCalled();
  });

  it("shares the limit with the form, so after 10 filings it says when to try again", async () => {
    for (let i = 0; i < 10; i++) {
      await expect(submitRequest({}, form(valid))).rejects.toThrow(
        "NEXT_REDIRECT",
      );
    }

    const state = await submitDocument({}, document("%PDF-1.7"));

    expect(state.error).toMatch(
      /^You've filed too many requests\. Try again in \d+ minutes?\.$/,
    );
    expect(ingest).not.toHaveBeenCalled();
  });

  it("says what WorkBot files when the document fits none of the kinds, filing nothing", async () => {
    vi.mocked(ingest).mockRejectedValueOnce(
      new UnfitDocumentError({ kind: "none", confidence: 0.9 }),
    );

    expect(await submitDocument({}, document("%PDF-1.7"))).toEqual({
      error:
        "WorkBot files invoices, emails, letters and job postings. This doesn't look like one.",
    });
    expect(track).not.toHaveBeenCalled();
  });

  it("says when WorkBot can't read the document, or can't file it", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(ingest).mockRejectedValueOnce(new BadAnswerError("No kind."));
    expect(await submitDocument({}, document("%PDF-1.7"))).toEqual({
      error: "WorkBot couldn't read this document. Try another.",
    });
    vi.mocked(ingest).mockRejectedValueOnce(new Error("overloaded"));
    expect(await submitDocument({}, document("%PDF-1.7"))).toEqual({
      error: "WorkBot couldn't file this document. Try again.",
    });
    expect(track).not.toHaveBeenCalled();
    vi.mocked(console.error).mockRestore();
  });

  it("sends a signed-out visit to sign in before reading anything", async () => {
    signedOut();
    await expect(submitDocument({}, document("%PDF-1.7"))).rejects.toThrow(
      "NEXT_REDIRECT /sign-in?next=/requests/new",
    );
    expect(ingest).not.toHaveBeenCalled();
  });
});
