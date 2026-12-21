import { beforeEach, describe, expect, it, vi } from "vitest";

const memo = vi.hoisted(() => ({ results: new Map<unknown, unknown>() }));

vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  // Vitest has no server render, so stand in for one render's cache.
  cache:
    <A extends unknown[], R>(fn: (...args: A) => R) =>
    (...args: A): R => {
      if (!memo.results.has(args[0])) memo.results.set(args[0], fn(...args));
      return memo.results.get(args[0]) as R;
    },
}));
vi.mock("next/server", () => ({ connection: vi.fn() }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));
vi.mock("@/lib/auth", () => ({ currentUser: vi.fn(), requireUser: vi.fn() }));
vi.mock("@/lib/requests/store", () => ({ getRequest: vi.fn() }));
vi.mock("@/components/request-form", () => ({ RequestForm: () => null }));
vi.mock("@/lib/requests/actions", () => ({ editRequest: vi.fn() }));
import { currentUser, requireUser } from "@/lib/auth";
import { getRequest } from "@/lib/requests/store";

import Page, { generateMetadata } from "./page";

const row = (title: string) =>
  ({
    id: "r1",
    title,
    details: "d",
    team: "support",
    priority: "normal",
  }) as never;
const props = { params: Promise.resolve({ id: "r1" }) } as never;

// The page's content is the one component inside its Suspense.
async function content() {
  const page = Page(props) as {
    props: {
      children: {
        props: {
          children: { type: (p: unknown) => Promise<unknown>; props: unknown };
        };
      };
    };
  };
  const el = page.props.children.props.children;
  return el.type(el.props);
}

beforeEach(() => {
  memo.results.clear();
  vi.mocked(currentUser).mockResolvedValue({ email: "a@b.c" } as never);
  vi.mocked(requireUser).mockResolvedValue(undefined as never);
  vi.mocked(getRequest).mockReset();
  vi.mocked(getRequest).mockResolvedValue(row("First"));
});

describe("the edit page", () => {
  it("reads the request once for its metadata and content", async () => {
    await generateMetadata(props);
    await content();
    expect(getRequest).toHaveBeenCalledTimes(1);
  });

  it("reads again on a new request, so an edit shows", async () => {
    await generateMetadata(props);
    memo.results.clear();
    vi.mocked(getRequest).mockResolvedValue(row("Second"));
    expect(await generateMetadata(props)).toMatchObject({
      title: "Edit Second",
    });
    expect(getRequest).toHaveBeenCalledTimes(2);
  });

  it("renders not found for an unknown id", async () => {
    vi.mocked(getRequest).mockResolvedValue(undefined as never);
    expect(await generateMetadata(props)).toEqual({
      title: "Request not found",
    });
    await expect(content()).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("keeps the title and the database out of reach when signed out", async () => {
    vi.mocked(currentUser).mockResolvedValue(null as never);
    vi.mocked(requireUser).mockRejectedValue(new Error("redirect"));
    expect(await generateMetadata(props)).toEqual({ title: "Edit request" });
    await expect(content()).rejects.toThrow("redirect");
    expect(getRequest).not.toHaveBeenCalled();
  });
});
