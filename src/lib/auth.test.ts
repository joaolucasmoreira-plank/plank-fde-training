import { beforeEach, describe, expect, it, vi } from "vitest";

import { changeLevel, removePerson } from "@/lib/people";
import { asOwner, setPeople } from "@/lib/test-database";

const settings = vi.hoisted(() => ({
  neonAuth: {
    baseUrl: "https://auth.example/neondb/auth",
    cookieSecret: "s".repeat(32),
  } as { baseUrl: string; cookieSecret: string } | undefined,
}));

vi.mock("@/lib/config", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/config")>();
  return {
    ...actual,
    config: new Proxy(actual.config, {
      get: (target, key) =>
        key in settings
          ? settings[key as keyof typeof settings]
          : target[key as keyof typeof target],
    }),
  };
});

// Neon Auth answers what each test says, without the network.
const getSession = vi.hoisted(() => vi.fn());
vi.mock("@neon/auth/server", () => ({
  createAuthServer: () => ({ getSession }),
  extractNeonAuthCookies: () => "",
}));

const jar = vi.hoisted(() => ({ session: true }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    set: () => {},
    has: (name: string) =>
      jar.session && name === "__Secure-neon-auth.session_token",
  }),
  headers: async () => new Headers(),
}));

const redirect = vi.hoisted(() =>
  vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT ${url}`);
  }),
);
const notFound = vi.hoisted(() =>
  vi.fn(() => {
    throw new Error("NEXT_HTTP_ERROR_FALLBACK;404");
  }),
);
vi.mock("next/navigation", () => ({ redirect, notFound }));

// React's cache() only remembers inside a request; outside one, each call
// runs, which is what these tests want.
const { currentUser, requireUser } = await import("./auth");

function session(email: string, emailVerified = true) {
  return { data: { user: { email, emailVerified, name: "Ana" } }, error: null };
}

beforeEach(async () => {
  await setPeople({ "ana@example.com": "agent", "ada@example.com": "admin" });
  settings.neonAuth = {
    baseUrl: "https://auth.example/neondb/auth",
    cookieSecret: "s".repeat(32),
  };
  getSession.mockReset();
  jar.session = true;
});

describe("currentUser", () => {
  it("is the signed-in person, by their lowercased email", async () => {
    getSession.mockResolvedValue(session("Ana@Example.com"));

    expect(await currentUser()).toEqual({
      email: "ana@example.com",
      name: "Ana",
      level: "agent",
    });
  });

  it("follows the list from one request to the next", async () => {
    getSession.mockResolvedValue(session("ana@example.com"));

    await changeLevel("ana@example.com", "viewer");
    expect(await currentUser()).toMatchObject({ level: "viewer" });
    await removePerson("ana@example.com");
    expect(await currentUser()).toBeNull();
  });

  it("is null, and logs why, when the database fails", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    getSession.mockResolvedValue(session("ana@example.com"));
    await asOwner("alter table people rename to gone");
    try {
      expect(await currentUser()).toBeNull();
    } finally {
      await asOwner("alter table gone rename to people");
    }
    expect(log).toHaveBeenCalledWith(
      "Couldn't read the list of people:",
      expect.stringContaining("people"),
    );
    log.mockRestore();
  });

  it("is null without a session", async () => {
    getSession.mockResolvedValue({ data: null, error: null });

    expect(await currentUser()).toBeNull();
  });

  it("is null for an email that isn't on the list, even with a session", async () => {
    getSession.mockResolvedValue(session("eve@evil.example"));

    expect(await currentUser()).toBeNull();
  });

  it("is null for an email that isn't verified", async () => {
    getSession.mockResolvedValue(session("ana@example.com", false));

    expect(await currentUser()).toBeNull();
  });

  it("is null, and logs why, when Neon Auth fails", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    getSession.mockResolvedValue({
      data: null,
      error: { message: "fetch failed" },
    });

    expect(await currentUser()).toBeNull();
    expect(log).toHaveBeenCalledWith(
      "Couldn't read the session from Neon Auth:",
      "fetch failed",
    );
    log.mockRestore();
  });

  it("is null without asking Neon Auth when there's no session cookie", async () => {
    jar.session = false;

    expect(await currentUser()).toBeNull();
    expect(getSession).not.toHaveBeenCalled();
  });

  it("is null, and logs why, when Neon Auth throws", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    getSession.mockRejectedValue(new Error("socket hang up"));

    expect(await currentUser()).toBeNull();
    expect(log).toHaveBeenCalledWith(
      "Couldn't read the session from Neon Auth:",
      "socket hang up",
    );
    log.mockRestore();
  });

  it("is null without asking anyone when Neon Auth isn't set up", async () => {
    settings.neonAuth = undefined;

    expect(await currentUser()).toBeNull();
    expect(getSession).not.toHaveBeenCalled();
  });
});

describe("requireUser", () => {
  it("sends a signed-out visit to sign in, and back", async () => {
    getSession.mockResolvedValue({ data: null, error: null });

    await expect(requireUser("/requests/new", "agent")).rejects.toThrow(
      "NEXT_REDIRECT /sign-in?next=%2Frequests%2Fnew",
    );
  });

  it("gives the not-found page to someone whose level is too low", async () => {
    getSession.mockResolvedValue(session("ana@example.com"));

    for (const level of ["viewer", "agent"] as const) {
      await expect(requireUser("/requests", level)).resolves.toMatchObject({
        email: "ana@example.com",
      });
    }
    await expect(requireUser("/admin/overview", "admin")).rejects.toThrow(
      "NEXT_HTTP_ERROR_FALLBACK;404",
    );
  });
});
