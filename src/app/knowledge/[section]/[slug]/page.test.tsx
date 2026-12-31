import type { User } from "@/lib/auth";
import { describe, expect, it, vi } from "vitest";

import { generateMetadata } from "./page";

const currentUser = vi.hoisted(() =>
  vi.fn<() => Promise<User | null>>(async () => ({
    email: "ana@example.com",
    name: "Ana",
    level: "agent",
  })),
);
vi.mock("@/lib/auth", () => ({ currentUser, requireUser: vi.fn() }));
vi.mock("next/server", async (original) => ({
  ...(await original<typeof import("next/server")>()),
  connection: async () => {},
}));

const params = (section: string, slug: string) => ({
  params: Promise.resolve({ section, slug }),
  searchParams: Promise.resolve({}),
});

describe("generateMetadata of /knowledge/[section]/[slug]", () => {
  it("titles a document after itself, with its summary", async () => {
    const metadata = await generateMetadata(params("it", "access-reviews"));

    expect(metadata.title).toBe("Access reviews");
    expect(metadata.description).toContain(
      "How you get access to company systems",
    );
  });

  it("titles an unknown path as not found", async () => {
    expect(await generateMetadata(params("it", "nope"))).toEqual({
      title: "Document not found",
    });
  });

  it("gives the general title to nobody signed in, known path or not", async () => {
    for (const [section, slug] of [
      ["it", "access-reviews"],
      ["it", "nope"],
    ]) {
      currentUser.mockResolvedValueOnce(null);
      expect(await generateMetadata(params(section, slug))).toEqual({
        title: "Knowledge base",
      });
    }
  });
});
