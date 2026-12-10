import { beforeEach, describe, expect, it, vi } from "vitest";

const settings = vi.hoisted(() => ({
  neonAuth: {
    baseUrl: "https://auth.example/neondb/auth",
    cookieSecret: "s".repeat(32),
  } as { baseUrl: string; cookieSecret: string } | undefined,
  allowedEmails: ["ana@example.com", "@plank.example", "ada@example.com"],
  adminEmails: ["ada@example.com"],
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
const { currentUser, emailListed, requireAdmin, requireUser } =
  await import("./auth");

function session(email: string, emailVerified = true) {
  return { data: { user: { email, emailVerified, name: "Ana" } }, error: null };
}

beforeEach(() => {
  settings.neonAuth = {
    baseUrl: "https://auth.example/neondb/auth",
    cookieSecret: "s".repeat(32),
  };
  getSession.mockReset();
  jar.session = true;
});

describe("emailListed", () => {
  const list = ["ana@example.com", "@plank.example"];

  it.each(["ana@example.com", "Ana@Example.COM", "bo@plank.example"])(
    "lists %s",
    (email) => {
      expect(emailListed(email, list)).toBe(true);
    },
  );

  it.each([
    "bo@example.com",
    "ana@example.com.evil.example",
    "bo@sub.plank.example",
    "bo@evilplank.example",
    "@plank.example",
    "plank.example",
  ])("doesn't list %s", (email) => {
    expect(emailListed(email, list)).toBe(false);
  });

  it("lists no one when the list is empty", () => {
    expect(emailListed("ana@example.com", [])).toBe(false);
  });
});

describe("currentUser", () => {
  it("is the signed-in person, by their lowercased email", async () => {
    getSession.mockResolvedValue(session("Ana@Example.com"));

    expect(await currentUser()).toEqual({
      email: "ana@example.com",
      name: "Ana",
      admin: false,
    });
  });

  it("knows an admin from ADMIN_EMAILS", async () => {
    getSession.mockResolvedValue(session("ada@example.com"));

    expect(await currentUser()).toMatchObject({ admin: true });
  });

  it("lets in anyone on an allowed domain", async () => {
    getSession.mockResolvedValue(session("bo@plank.example"));

    expect(await currentUser()).toMatchObject({ email: "bo@plank.example" });
  });

  it("is null without a session", async () => {
    getSession.mockResolvedValue({ data: null, error: null });

    expect(await currentUser()).toBeNull();
  });

  it("is null for an email that isn't allowed, even with a session", async () => {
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

describe("requireUser and requireAdmin", () => {
  it("send a signed-out visit to sign in, and back", async () => {
    getSession.mockResolvedValue({ data: null, error: null });

    await expect(requireUser("/requests/new")).rejects.toThrow(
      "NEXT_REDIRECT /sign-in?next=%2Frequests%2Fnew",
    );
    await expect(requireAdmin("/admin/settings")).rejects.toThrow(
      "NEXT_REDIRECT /sign-in?next=%2Fadmin%2Fsettings",
    );
  });

  it("give the admin area's not-found page to anyone but an admin", async () => {
    getSession.mockResolvedValue(session("ana@example.com"));

    await expect(requireUser("/requests")).resolves.toMatchObject({
      email: "ana@example.com",
    });
    await expect(requireAdmin("/admin/overview")).rejects.toThrow(
      "NEXT_HTTP_ERROR_FALLBACK;404",
    );
  });

  it("let an admin in", async () => {
    getSession.mockResolvedValue(session("ada@example.com"));

    await expect(requireAdmin("/admin/overview")).resolves.toMatchObject({
      admin: true,
    });
  });
});
