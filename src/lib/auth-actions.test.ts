import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  signInCheckEmailLimit,
  signInCheckIpLimit,
  signInSendEmailLimit,
  signInSendIpLimit,
  type RateLimit,
} from "./rate-limit";
import { signIn, signOut, type SignInState } from "./auth-actions";

// The list has only ana@example.com; Neon Auth answers what each test says.
const neon = vi.hoisted(() => ({
  configured: true,
  sendVerificationOtp: vi.fn(),
  emailOtp: vi.fn(),
  signOut: vi.fn(),
}));
vi.mock("@/lib/auth", () => {
  const client = {
    emailOtp: { sendVerificationOtp: neon.sendVerificationOtp },
    signIn: { emailOtp: neon.emailOtp },
    signOut: neon.signOut,
  };
  return {
    emailCodes: () => (neon.configured ? client : undefined),
    neonAuth: () => (neon.configured ? client : undefined),
  };
});

vi.mock("@/lib/people", () => ({
  personOf: async (email: string) => {
    if (counts.unreadable) throw new Error("db down for ana@example.com");
    return email === "ana@example.com" ? { email } : null;
  },
}));

// Counts kept in memory, by limit and person, as the database would.
const counts = vi.hoisted(() => ({
  taken: new Map<string, number>(),
  pruned: 0,
  broken: false,
  unreadable: false,
  forwardedFor: null as string | null,
}));
// The browser's cookies: Neon Auth's, and one of WorkBot's own. Like a
// browser, the jar ignores a change to a __Secure- cookie that isn't Secure.
const jar = vi.hoisted(() => new Map<string, string>());
const written = vi.hoisted(() => [] as Record<string, unknown>[]);
vi.mock("next/headers", () => ({
  headers: async () =>
    new Headers(
      counts.forwardedFor ? { "x-forwarded-for": counts.forwardedFor } : {},
    ),
  cookies: async () => ({
    getAll: () => [...jar].map(([name, value]) => ({ name, value })),
    set: (cookie: {
      name: string;
      value: string;
      secure?: boolean;
      maxAge?: number;
    }) => {
      written.push(cookie);
      if (cookie.name.startsWith("__Secure-") && !cookie.secure) return;
      if (cookie.maxAge === 0) jar.delete(cookie.name);
      else jar.set(cookie.name, cookie.value);
    },
  }),
}));

vi.mock("@/lib/rate-limit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/rate-limit")>();
  return {
    ...actual,
    pruneSignInCounts: async () => {
      if (counts.broken) throw new Error("db down for ana@example.com");
      counts.pruned++;
    },
    takeRateLimit: async (limit: RateLimit, who: string) => {
      const key = `${limit.name}:${who.toLowerCase()}`;
      const count = (counts.taken.get(key) ?? 0) + 1;
      counts.taken.set(key, count);
      return { allowed: count <= limit.limit, retryAfter: 60 };
    },
  };
});

const redirect = vi.hoisted(() =>
  vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT ${url}`);
  }),
);
vi.mock("next/navigation", () => ({ redirect }));

function form(fields: Record<string, string>) {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}

const start: SignInState = { step: "email" };

beforeEach(() => {
  neon.configured = true;
  neon.sendVerificationOtp.mockReset().mockResolvedValue({ error: null });
  neon.emailOtp.mockReset().mockResolvedValue({ error: null });
  neon.signOut.mockReset().mockResolvedValue({ error: null });
  redirect.mockClear();
  counts.taken.clear();
  counts.pruned = 0;
  counts.broken = false;
  counts.unreadable = false;
  counts.forwardedFor = null;
  jar.clear();
  written.length = 0;
  jar.set("__Secure-neon-auth.session_token", "token");
  jar.set("__Secure-neon-auth.local.session_data", "data");
  jar.set("visitor", "0b9c5f0e-4c1a-4f3e-9a51-6f2d8e7b1c2d");
});

describe("signIn, sending the code", () => {
  it("sends a code to an allowed email and asks for it", async () => {
    expect(await signIn(start, form({ email: " Ana@Example.com " }))).toEqual({
      step: "code",
      email: "ana@example.com",
    });
    expect(neon.sendVerificationOtp).toHaveBeenCalledWith({
      email: "ana@example.com",
      type: "sign-in",
    });
  });

  it("answers the same to an email that isn't allowed, sending nothing", async () => {
    expect(await signIn(start, form({ email: "eve@evil.example" }))).toEqual({
      step: "code",
      email: "eve@evil.example",
    });
    expect(neon.sendVerificationOtp).not.toHaveBeenCalled();
  });

  it.each(["", "ana", "ana@", `${"a".repeat(250)}@example.com`])(
    "asks again for an invalid email %j",
    async (email) => {
      expect(await signIn(start, form({ email }))).toEqual({
        step: "email",
        error: "Enter a valid email address.",
      });
      expect(neon.sendVerificationOtp).not.toHaveBeenCalled();
    },
  );

  it("logs why when Neon Auth can't send the code, but answers as if it did", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    neon.sendVerificationOtp.mockResolvedValue({
      error: { message: "rate limited" },
    });

    expect(await signIn(start, form({ email: "ana@example.com" }))).toEqual({
      step: "code",
      email: "ana@example.com",
    });
    expect(log).toHaveBeenCalledWith(
      "Neon Auth didn't send a sign-in code:",
      "rate limited",
    );
    log.mockRestore();
  });

  it("answers as if it sent the code when the call throws, logging neither email nor code", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    neon.sendVerificationOtp.mockRejectedValue(new Error("fetch failed"));

    expect(await signIn(start, form({ email: "ana@example.com" }))).toEqual({
      step: "code",
      email: "ana@example.com",
    });
    expect(log).toHaveBeenCalled();
    expect(JSON.stringify(log.mock.calls)).not.toContain("ana@example.com");
    log.mockRestore();
  });

  it("says sign-in isn't set up when Neon Auth isn't", async () => {
    neon.configured = false;

    expect(await signIn(start, form({ email: "ana@example.com" }))).toEqual({
      step: "email",
      email: "ana@example.com",
      error: "Sign-in isn't set up on this copy of WorkBot.",
    });
  });
});

describe("signIn, changing the email", () => {
  it("goes back to the email step, keeping the email, and sends nothing", async () => {
    expect(
      await signIn(
        { step: "code", email: "ana@example.com" },
        form({ email: "ana@example.com", change: "" }),
      ),
    ).toEqual({ step: "email", email: "ana@example.com" });
    expect(neon.sendVerificationOtp).not.toHaveBeenCalled();
  });
});

describe("signIn, with the code", () => {
  const codeStep: SignInState = { step: "code", email: "ana@example.com" };

  it("signs in and opens next", async () => {
    await expect(
      signIn(
        codeStep,
        form({
          email: "ana@example.com",
          code: "123 456",
          next: "/requests/new",
        }),
      ),
    ).rejects.toThrow("NEXT_REDIRECT /requests/new");
    expect(neon.emailOtp).toHaveBeenCalledWith({
      email: "ana@example.com",
      otp: "123456",
    });
  });

  it("opens the request list, never another site, when next isn't a path here", async () => {
    await expect(
      signIn(
        codeStep,
        form({
          email: "ana@example.com",
          code: "123456",
          next: "//evil.example",
        }),
      ),
    ).rejects.toThrow("NEXT_REDIRECT /requests");
    expect(redirect).toHaveBeenCalledWith("/requests");
  });

  it.each(["", "12345", "1234567", "abcdef"])(
    "asks again for a code that isn't 6 digits: %j",
    async (code) => {
      expect(
        await signIn(codeStep, form({ email: "ana@example.com", code })),
      ).toEqual({
        step: "code",
        email: "ana@example.com",
        error: "Enter the 6-digit code.",
      });
      expect(neon.emailOtp).not.toHaveBeenCalled();
    },
  );

  it("says the code didn't work when Neon Auth refuses it", async () => {
    neon.emailOtp.mockResolvedValue({
      error: { message: "INVALID_OTP", status: 400 },
    });

    expect(
      await signIn(
        codeStep,
        form({ email: "ana@example.com", code: "000000" }),
      ),
    ).toMatchObject({
      step: "code",
      error: expect.stringContaining("didn't work"),
    });
    expect(redirect).not.toHaveBeenCalled();
  });

  it("says sign-in isn't working, not that the code is wrong, when Neon Auth fails", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    neon.emailOtp.mockResolvedValue({
      error: { message: "Bad gateway", status: 502 },
    });

    expect(
      await signIn(
        codeStep,
        form({ email: "ana@example.com", code: "123456" }),
      ),
    ).toEqual({
      step: "code",
      email: "ana@example.com",
      error: "Sign-in isn't working right now. Try again in a minute.",
    });
    expect(log).toHaveBeenCalledWith(
      "Neon Auth didn't check a sign-in code:",
      "Bad gateway",
    );
    log.mockRestore();
  });

  it("says sign-in isn't working when checking the code throws, logging neither email nor code", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    neon.emailOtp.mockRejectedValue(new Error("fetch failed"));

    expect(
      await signIn(
        codeStep,
        form({ email: "ana@example.com", code: "123456" }),
      ),
    ).toEqual({
      step: "code",
      email: "ana@example.com",
      error: "Sign-in isn't working right now. Try again in a minute.",
    });
    expect(log).toHaveBeenCalled();
    const logged = JSON.stringify(log.mock.calls);
    expect(logged).not.toContain("ana@example.com");
    expect(logged).not.toContain("123456");
    expect(redirect).not.toHaveBeenCalled();
    log.mockRestore();
  });

  it("never signs in an email that isn't allowed, whatever the code", async () => {
    expect(
      await signIn(
        codeStep,
        form({ email: "eve@evil.example", code: "123456" }),
      ),
    ).toMatchObject({
      step: "code",
      error: expect.stringContaining("didn't work"),
    });
    expect(neon.emailOtp).not.toHaveBeenCalled();
  });
});

describe("signOut", () => {
  it("signs out, deletes Neon Auth's cookies and opens the home page", async () => {
    await expect(signOut()).rejects.toThrow("NEXT_REDIRECT /");
    expect(neon.signOut).toHaveBeenCalled();
    expect([...jar.keys()]).toEqual(["visitor"]);
    for (const cookie of written) {
      expect(cookie).toMatchObject({ path: "/", secure: true, maxAge: 0 });
    }
  });

  it("still signs the browser out when Neon Auth fails", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    neon.signOut.mockRejectedValue(new Error("fetch failed"));

    await expect(signOut()).rejects.toThrow("NEXT_REDIRECT /");
    expect([...jar.keys()]).toEqual(["visitor"]);
    expect(log).toHaveBeenCalledWith(
      "Neon Auth didn't sign out:",
      "fetch failed",
    );
    log.mockRestore();
  });
});

describe("signIn, rate limits", () => {
  const tooMany = "Too many tries. Wait a few minutes, then try again.";
  const broken = "Sign-in isn't working right now. Try again in a minute.";
  const ana = "ana@example.com";
  const codeStep: SignInState = { step: "code", email: ana };

  beforeEach(() => {
    neon.emailOtp.mockResolvedValue({ error: { status: 400 } });
  });

  async function send(email: string, previous: SignInState = start) {
    return signIn(previous, form({ email }));
  }
  async function check(email: string, code = "123456") {
    return signIn({ step: "code", email }, form({ email, code }));
  }
  async function logged(run: () => Promise<unknown>) {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await run();
      const lines = JSON.stringify(log.mock.calls);
      for (const secret of [ana, "123456", "203.0.113."]) {
        expect(lines).not.toContain(secret);
      }
    } finally {
      log.mockRestore();
    }
  }

  it("refuses the sixth code for one email, from 6 different addresses", async () => {
    for (let i = 1; i <= 5; i++) {
      counts.forwardedFor = `203.0.113.${i}`;
      expect(await send(ana)).toEqual({ step: "code", email: ana });
    }
    counts.forwardedFor = "203.0.113.6";
    expect(await send(" ANA@example.com ")).toEqual({
      step: "email",
      email: ana,
      error: tooMany,
    });
    expect(neon.sendVerificationOtp).toHaveBeenCalledTimes(5);
  });

  it("limits sending by IP address at 30, whatever the email", async () => {
    counts.forwardedFor = "203.0.113.9, 10.0.0.1";
    for (let i = 0; i < 30; i++) {
      expect((await send(`u${i}@example.com`)).error).toBeUndefined();
    }
    expect((await send("u30@example.com")).error).toBe(tooMany);
    expect(counts.taken.get(`${signInSendIpLimit.name}:203.0.113.9`)).toBe(31);
    expect(counts.taken.has(`${signInSendIpLimit.name}:10.0.0.1`)).toBe(false);
  });

  it("limits checking at 10 for an email and 30 for an IP address", async () => {
    for (let i = 0; i < 10; i++) await check(ana);
    expect(neon.emailOtp).toHaveBeenCalledTimes(10);
    expect(await check(ana)).toEqual({
      step: "code",
      email: ana,
      error: tooMany,
    });
    expect(neon.emailOtp).toHaveBeenCalledTimes(10);

    counts.forwardedFor = "203.0.113.7";
    for (let i = 0; i < 30; i++) await check(`u${i}@example.com`);
    expect((await check("u30@example.com")).error).toBe(tooMany);
    expect(counts.taken.get(`${signInCheckIpLimit.name}:203.0.113.7`)).toBe(31);
  });

  it("checks the IP address first, and the email only when it is allowed", async () => {
    counts.forwardedFor = "203.0.113.8";
    counts.taken.set(`${signInSendIpLimit.name}:203.0.113.8`, 30);
    await send(ana);
    expect(counts.taken.has(`${signInSendEmailLimit.name}:${ana}`)).toBe(false);
    counts.taken.set(`${signInCheckIpLimit.name}:203.0.113.8`, 30);
    await check(ana);
    expect(counts.taken.has(`${signInCheckEmailLimit.name}:${ana}`)).toBe(
      false,
    );
  });

  it("answers an email that isn't allowed the same, over the limit too", async () => {
    for (let i = 0; i < 5; i++) await send("eve@evil.example");
    expect(await send("eve@evil.example")).toEqual({
      step: "email",
      email: "eve@evil.example",
      error: tooMany,
    });
    for (let i = 0; i < 10; i++) await check("eve@evil.example");
    expect((await check("eve@evil.example")).error).toBe(tooMany);
    expect(neon.sendVerificationOtp).not.toHaveBeenCalled();
  });

  it("limits by email alone without an IP address", async () => {
    for (let i = 0; i < 5; i++) await send(ana);
    expect((await send(ana)).error).toBe(tooMany);
    expect([...counts.taken.keys()].every((key) => key.includes("email"))).toBe(
      true,
    );
  });

  it("keeps the person on the code step when Send a new code is over the limit", async () => {
    for (let i = 0; i < 5; i++) await send(ana);
    expect(await send(ana, codeStep)).toEqual({
      step: "code",
      email: ana,
      error: tooMany,
    });
  });

  it("counts nothing for an invalid email, a bad code, or going back", async () => {
    await send("ana");
    await check(ana, "12345");
    await signIn(codeStep, form({ email: ana, change: "" }));
    expect(counts.taken.size).toBe(0);
    expect(counts.pruned).toBe(0);
  });

  it("deletes the old sign-in counts on every counted attempt, refused ones too", async () => {
    await send(ana);
    await check(ana);
    for (let i = 0; i < 5; i++) await send(ana);
    expect(counts.pruned).toBe(7);
  });

  it.each(["broken", "unreadable"] as const)(
    "says sign-in isn't working, calling Neon Auth never, when the counts or the list can't be read (%s)",
    async (what) => {
      counts[what] = true;
      await logged(async () => {
        expect(await send(ana)).toEqual({
          step: "email",
          email: ana,
          error: broken,
        });
        expect(await send(ana, codeStep)).toEqual({
          step: "code",
          email: ana,
          error: broken,
        });
        expect(await check(ana)).toEqual({
          step: "code",
          email: ana,
          error: broken,
        });
      });
      expect(neon.sendVerificationOtp).not.toHaveBeenCalled();
      expect(neon.emailOtp).not.toHaveBeenCalled();
    },
  );

  it("logs neither email, code nor address when refused", async () => {
    counts.forwardedFor = "203.0.113.5";
    await logged(async () => {
      for (let i = 0; i < 12; i++) await send(ana);
      for (let i = 0; i < 12; i++) await check(ana);
    });
  });
});
