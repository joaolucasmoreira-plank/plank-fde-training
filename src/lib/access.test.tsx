import { prerender } from "react-dom/static";
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { entities } from "@/lib/entities";
import { levelsOf, pagePath } from "@/lib/entity";
import { atLeast, type Level, levels } from "@/lib/levels";
import { createRequest } from "@/lib/requests/store";
import { addService } from "@/lib/services";
import { asOwner, setPeople } from "@/lib/test-database";

// Every page, API route and Server Action against each level, with the real
// check and the real list. A new one fails here until it's in a table below,
// except a generated entity's, whose levels come from its description.

const signedIn = vi.hoisted(() => ({
  email: null as string | null,
  headers: new Headers(),
}));
vi.mock("@neon/auth/server", () => ({
  createAuthServer: () => ({
    getSession: async () => ({
      data: signedIn.email && {
        user: { email: signedIn.email, emailVerified: true, name: "" },
      },
      error: null,
    }),
  }),
  extractNeonAuthCookies: () => "",
}));
vi.mock("@/lib/config", async (importOriginal) => {
  const { config } = await importOriginal<typeof import("@/lib/config")>();
  const neonAuth = { baseUrl: "https://auth.example/auth", cookieSecret: "s" };
  return { config: { ...config, neonAuth } };
});
vi.mock("next/headers", () => ({
  cookies: async () => ({ has: () => true, set: () => {} }),
  headers: async () => signedIn.headers,
}));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  redirect: (url: string) => {
    throw new Error(`redirect ${url}`);
  },
  notFound: () => {
    throw new Error("not found");
  },
  usePathname: () => "/",
  useRouter: () => ({}),
}));
vi.mock("next/cache", () => ({ io: async () => {}, refresh: () => {} }));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  connection: async () => {},
}));
// Nothing here may leave the machine, whoever asks.
const send = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@/inngest/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/inngest/client")>();
  Object.assign(actual.inngest, { send });
  return actual;
});
vi.mock("@/lib/github", () => ({ withGitHub: vi.fn(), ticketSource: null }));

const as = (level: Level | null) => {
  signedIn.email = level && `${level}@example.com`;
};

let id: string;
beforeEach(async () => {
  await asOwner("truncate requests cascade");
  await setPeople(
    Object.fromEntries(levels.map((level) => [`${level}@example.com`, level])),
  );
  ({ id } = await createRequest({
    title: "Fix the printer",
    details: "It jams.",
    team: "it",
    priority: "normal",
  }));
});

type PageInput = { params: Promise<object>; searchParams: Promise<object> };

const modules = {
  pages: import.meta.glob<{ default: (props: PageInput) => ReactElement }>(
    "../app/**/page.tsx",
  ),
  routes: import.meta.glob<
    Record<string, (request: Request) => Promise<Response>>
  >("../app/api/**/route.ts"),
  actions: import.meta.glob<
    Record<string, (...args: unknown[]) => Promise<unknown>>
  >(["./*actions.ts", "./requests/actions.ts"]),
};

/** The level each page needs; "open" ones have no check. */
const pages: Record<string, Level | "open"> = {
  "": "open",
  admin: "open", // It only leads to /admin/overview.
  "admin/assistant": "admin",
  "admin/evals": "admin",
  "admin/inbox": "admin",
  "admin/overview": "admin",
  "admin/prompts": "admin",
  "admin/settings": "admin",
  "admin/tickets": "admin",
  "admin/traces": "admin",
  "admin/users": "admin",
  chat: "agent",
  dashboards: "agent",
  knowledge: "viewer",
  "knowledge/[section]/[slug]": "viewer",
  policies: "open",
  "policies/[slug]": "open",
  requests: "viewer",
  "requests/[id]": "viewer",
  "requests/[id]/edit": "agent",
  "requests/new": "agent",
  settings: "viewer",
  "sign-in": "open",
  voice: "agent",
  ...Object.fromEntries(
    entities.map((one) => [pagePath(one).slice(1), levelsOf(one).read]),
  ),
};

const pageFile = (page: string) => `../app/${page && `${page}/`}page.tsx`;

/** What a page refuses with, or its markup. */
async function open(page: string) {
  const { default: Page } = await modules.pages[pageFile(page)]();
  const params = { id, section: "faq", slug: "expenses" };
  const errors: string[] = [];
  const { prelude } = await prerender(
    <Page
      params={Promise.resolve(params)}
      searchParams={Promise.resolve({})}
    />,
    { onError: (error) => void errors.push((error as Error).message) },
  );
  const markup = await new Response(prelude).text();
  return {
    refused: errors.find((e) => /^(redirect|not found)/.test(e)),
    markup,
  };
}

describe("pages", () => {
  it("are all here", () => {
    expect(Object.keys(pages).map(pageFile).sort()).toEqual(
      Object.keys(modules.pages).sort(),
    );
  });

  it.each(Object.entries(pages).filter(([, needed]) => needed !== "open"))(
    "/%s needs %s",
    async (page, needed) => {
      as(null);
      expect((await open(page)).refused).toMatch(
        /^redirect \/sign-in\?next=%2F/,
      );
      for (const level of levels) {
        if (atLeast(level, needed as Level)) continue;
        as(level);
        expect((await open(page)).refused).toBe("not found");
      }
      as(needed as Level);
      // The article in this test doesn't exist, and that isn't a refusal.
      if (page.startsWith("knowledge/")) return;
      expect((await open(page)).refused).toBeUndefined();
    },
  );

  it.each(["", "requests", "requests/[id]", "knowledge", "settings"])(
    "/%s shows a viewer nothing that needs a higher level",
    async (page) => {
      const higher =
        /href="\/(chat|voice|dashboards|admin|requests\/new|requests\/[^"]*\/edit)|>(Connections|Investigate|Attach a recording|Delete|Start|Mark)/;
      as("viewer");
      expect((await open(page)).markup).not.toMatch(higher);
      if (["", "requests", "requests/[id]"].includes(page)) {
        as("agent");
        expect((await open(page)).markup).toMatch(higher);
      }
    },
  );

  it("offers the chat on the home page to someone signed out", async () => {
    as(null);
    expect((await open("")).markup).toContain('href="/chat"');
  });
});

/** The level each method of a route needs. */
const routes: Record<string, Record<string, Level> | "open"> = {
  chat: { POST: "agent" },
  documents: { POST: "agent" },
  generate: { POST: "agent" },
  "github-webhook": "open", // GitHub signs it.
  health: "open",
  inngest: "open", // Inngest signs it.
  intake: { POST: "agent" },
  requests: { GET: "viewer", POST: "agent" },
  transcribe: { POST: "agent" },
  voice: { POST: "agent" },
  ...Object.fromEntries(
    entities.map((one) => {
      const { read, add } = levelsOf(one);
      return [pagePath(one).slice(1), { GET: read, POST: add }];
    }),
  ),
};

const routeFile = (route: string) => `../app/api/${route}/route.ts`;

/** Every method that needs a level: its name, its route and the level. */
const guarded = Object.entries(routes).flatMap(([route, methods]) =>
  methods === "open"
    ? []
    : Object.entries(methods).map(
        ([method, level]) => [method, route, level] as const,
      ),
);

describe("API routes", () => {
  it("are all here, with every method", async () => {
    expect(Object.keys(routes).map(routeFile).sort()).toEqual(
      Object.keys(modules.routes).sort(),
    );
    for (const [route, methods] of Object.entries(routes)) {
      if (methods === "open") continue;
      const exported = Object.keys(await modules.routes[routeFile(route)]());
      expect(exported.filter((name) => /^[A-Z]+$/.test(name)).sort()).toEqual(
        Object.keys(methods).sort(),
      );
    }
  });

  it.each(guarded)("%s /api/%s needs %s", async (method, route, needed) => {
    const answer = async (level: Level | null) => {
      as(level);
      const handler = (await modules.routes[routeFile(route)]())[method];
      // With no body, so a POST that's let in is refused as unreadable.
      return handler(new Request(`http://localhost/api/${route}`, { method }));
    };
    const signedOut = await answer(null);
    expect(signedOut.status).toBe(401);
    expect(await signedOut.json()).toEqual({ error: "Sign in first" });
    for (const level of levels) {
      const response = await answer(level);
      if (atLeast(level, needed)) {
        expect([401, 403]).not.toContain(response.status);
        continue;
      }
      expect(response.status).toBe(403);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.json()).toEqual({
        error: "Your access level doesn't allow this",
      });
    }
  });
});

describe("A service's key", () => {
  beforeEach(() => asOwner("truncate services cascade"));

  it.each(guarded)("%s /api/%s needs %s", async (method, route, needed) => {
    const answer = async (key: string) => {
      const handler = (await modules.routes[routeFile(route)]())[method];
      const headers = { Authorization: `Bearer ${key}` };
      return handler(
        new Request(`http://localhost/api/${route}`, { method, headers }),
      );
    };
    // The key alone counts, whoever is signed in.
    as("admin");
    expect((await answer("wb_wrong")).status).toBe(401);
    for (const level of levels) {
      const key = await addService({ name: level, level }, 7, "terminal");
      const { status } = await answer(key);
      if (atLeast(level, needed)) expect([401, 403]).not.toContain(status);
      else expect(status).toBe(403);
    }
  });

  it("opens no page", async () => {
    const key = await addService({ name: "a", level: "admin" }, 7, "terminal");
    signedIn.headers = new Headers({ Authorization: `Bearer ${key}` });
    as(null);
    const { refused } = await open("requests");
    signedIn.headers = new Headers();
    expect(refused).toMatch(/sign-in/);
  });
});

const none = "00000000-0000-4000-8000-000000000000";
const form = (fields: Record<string, string> = {}) => {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
};

type Case = [name: string, needed: Level, ...args: unknown[]];

/** The one action every entity shares, at the level each one needs. */
const addsRecord = entities.map((one): Case => [
  "submitRecord",
  levelsOf(one).add,
  one.plural,
  {},
  form(),
]);

/** The level each action needs, and arguments that change nothing when it's let in. */
const actions: Record<string, [Level, ...unknown[]] | "open"> = {
  signIn: "open",
  signOut: "open",
  submitRequest: ["agent", {}, form()],
  editRequest: ["agent", none, {}, form()],
  changeStatus: ["agent", none, "done"],
  deleteRequest: ["agent", none],
  investigateRequest: ["agent", none],
  attachRecording: ["agent", none, {}, form()],
  submitDocument: ["agent", {}, form()],
  askAboutRecording: ["agent", none, {}, form()],
  forgetMemory: ["viewer", none],
  forgetEverything: ["viewer"],
  submitPerson: ["admin", {}, form()],
  changePerson: [
    "admin",
    {},
    form({ change: "remove", email: "nobody@example.com" }),
  ],
  makeKey: ["admin", {}, form()],
  changeService: ["admin", {}, form({ change: "revoke", key: none })],
  connectGitHub: ["admin", {}, form()],
  disconnectGitHub: ["admin"],
  revokeGitHub: ["admin", form({ email: "nobody@example.com" })],
  decideDraft: ["admin", none, {}, form({ decision: "cancel" })],
  changeRole: ["admin", form()],
  saveSplit: ["admin", {}, form()],
  addPromptVersion: ["admin", {}, form()],
  uploadDocuments: ["admin", {}, form()],
  reviewDocument: ["admin", {}, form()],
  runReminders: ["admin"],
  syncNow: ["admin"],
  reconcileNow: ["admin"],
};

describe("Server Actions", () => {
  const all = async () =>
    Object.assign(
      {},
      ...(await Promise.all(Object.values(modules.actions).map((m) => m()))),
    ) as Record<string, (...args: unknown[]) => Promise<unknown>>;

  it("are all here", async () => {
    expect([...Object.keys(actions), "submitRecord"].sort()).toEqual(
      Object.entries(await all())
        .filter(([, value]) => typeof value === "function")
        .map(([name]) => name)
        .sort(),
    );
  });

  it.each([
    ...Object.entries(actions).flatMap(([name, action]) =>
      action === "open" ? [] : [[name, ...action] as Case],
    ),
    ...addsRecord,
  ])("%s needs %s", async (name, needed, ...args) => {
    const action = (await all())[name];
    const refusal = async (level: Level | null) => {
      as(level);
      try {
        await action(...args);
      } catch (error) {
        return (error as Error).message;
      }
      return "";
    };
    expect(await refusal(null)).toMatch(/^redirect \/sign-in\?next=%2F/);
    for (const level of levels) {
      if (atLeast(level, needed)) {
        expect(await refusal(level)).not.toMatch(/^not found|sign-in/);
      } else {
        expect(await refusal(level)).toBe("not found");
      }
    }
  });
});
