import { beforeEach, describe, expect, it, vi } from "vitest";

import { changeStatus, editRequest, submitRequest } from "./actions";
import type { Status } from "./schema";
import { createRequest, getRequest, listRequests } from "./store";

const redirect = vi.hoisted(() =>
  vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT ${url}`);
  }),
);
vi.mock("next/navigation", () => ({ redirect }));

const refresh = vi.hoisted(() => vi.fn());
vi.mock("next/cache", () => ({ refresh }));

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

beforeEach(() => {
  delete (globalThis as { workbotRequests?: unknown }).workbotRequests;
  redirect.mockClear();
  refresh.mockClear();
});

describe("submitRequest", () => {
  it("saves a valid request and redirects to the list", async () => {
    await expect(submitRequest({}, form(valid))).rejects.toThrow(
      "NEXT_REDIRECT /requests",
    );

    expect(redirect).toHaveBeenCalledWith("/requests");
    expect(listRequests()).toMatchObject([
      { title: "Badge printer out of labels", team: "it", priority: "high" },
    ]);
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
    expect(listRequests()).toEqual([]);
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

    expect(listRequests()[0].details).toHaveLength(2000);
  });

  it("ignores fields the form doesn't have", async () => {
    const data = form({ ...valid, status: "done", id: "forged" });

    await expect(submitRequest({}, data)).rejects.toThrow("NEXT_REDIRECT");

    expect(listRequests()[0]).toMatchObject({ status: "open" });
    expect(listRequests()[0].id).not.toBe("forged");
  });
});

describe("changeStatus", () => {
  it("moves the request to the new status and refreshes the page", async () => {
    const request = createRequest(valid);

    await changeStatus(request.id, "in_progress");

    expect(getRequest(request.id)?.status).toBe("in_progress");
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("can move a request back to open", async () => {
    const request = createRequest(valid);
    await changeStatus(request.id, "done");

    await changeStatus(request.id, "open");

    expect(getRequest(request.id)?.status).toBe("open");
  });

  it("refreshes without changing anything for an unknown id", async () => {
    const request = createRequest(valid);

    await changeStatus(crypto.randomUUID(), "done");

    expect(listRequests()).toEqual([request]);
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("rejects an unknown status and changes nothing", async () => {
    const request = createRequest(valid);

    await expect(changeStatus(request.id, "closed" as Status)).rejects.toThrow(
      "Invalid status change.",
    );

    expect(getRequest(request.id)?.status).toBe("open");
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
    const request = createRequest(valid);
    await changeStatus(request.id, "done");

    await expect(editRequest(request.id, {}, form(edited))).rejects.toThrow(
      `NEXT_REDIRECT /requests/${request.id}`,
    );

    expect(getRequest(request.id)).toEqual({
      ...request,
      ...edited,
      title: "Badge printer still jams",
      status: "done",
    });
  });

  it("returns a message per invalid field and changes nothing", async () => {
    const request = createRequest(valid);
    const values = { ...edited, details: " " };

    const state = await editRequest(request.id, {}, form(values));

    expect(state).toEqual({
      errors: { details: "Describe what you need." },
      values,
    });
    expect(redirect).not.toHaveBeenCalled();
    expect(getRequest(request.id)).toEqual(request);
  });

  it("ignores fields the form doesn't have", async () => {
    const request = createRequest(valid);
    const data = form({ ...edited, status: "done", createdAt: "2000-01-01" });

    await expect(editRequest(request.id, {}, data)).rejects.toThrow(
      "NEXT_REDIRECT",
    );

    expect(getRequest(request.id)).toMatchObject({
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
