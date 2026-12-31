import { type ChildProcess, execFile, spawn } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import { once } from "node:events";
import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import {
  NEON_AUTH_SESSION_COOKIE_NAME,
  NEON_AUTH_SESSION_DATA_COOKIE_NAME,
} from "@neon/auth/server";
import { afterAll, beforeAll, expect, it } from "vitest";

// A new customer, a rule and an entity, each from its first step to the
// running app. All 3 are added to one temporary copy of the repository, which
// is built once and served from a database of its own, in the copy.

const repository = path.join(import.meta.dirname, "..");
const secret = randomBytes(32).toString("hex");
const admin = "ana@example.com";
const viewer = "vi@example.com";

/** All the programs get, so no key or setting of this machine reaches them. */
const env = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  NEXT_TELEMETRY_DISABLED: "1",
  CUSTOMER: "cedar-books",
  // Sign-in, as a deployment has it. The build needs it too: without it,
  // pages are built as signed out. Nothing answers at .invalid.
  NEON_AUTH_BASE_URL: "https://auth.invalid/auth",
  NEON_AUTH_COOKIE_SECRET: secret,
  // The webhook, which stays off without a token. Nothing here calls GitHub.
  GITHUB_WEBHOOK_SECRET: secret,
  GITHUB_MCP_TOKEN: "github_pat_test",
} as unknown as NodeJS.ProcessEnv;

const customer = {
  company: { name: "Cedar Books", description: "a shop that sells books" },
  assistant: "PageTurner",
  teams: [
    {
      id: "shop",
      label: "Shop floor",
      files: "the shop day to day, and anything that fits no other team",
      helpsEmployees: true,
    },
    {
      id: "orders",
      label: "Orders",
      files: "orders, deliveries and invoices",
      helpsEmployees: false,
    },
  ],
  roles: [],
  defaultTeam: "shop",
  alertTeam: "shop",
  exampleMatter: { matter: "Shifts", team: "shop" },
  filing: {
    invoice: "orders",
    complaintEmail: "shop",
    questionEmail: "shop",
    otherEmail: "shop",
    letter: "shop",
    job: "shop",
  },
  publicSections: ["faq"],
  ticketRepository: "cedar-books/tickets",
};

const rule = `rule team-parcel
  on ticket team
  when title has "parcel"
  do set orders
`;

const entity = {
  name: "book-club",
  plural: "book-clubs",
  label: "Book clubs",
  access: "user",
  fields: [{ name: "name", label: "Name", type: "text", required: true }],
};

let root: string;
let app: ChildProcess | undefined;
let url: string;
/** The key of a service that is a viewer. */
let serviceKey: string;
/** Stops the program that is running when the time is up. */
const stopped = new AbortController();

const execute = promisify(execFile);
const at = (file: string) => path.join(root, file);

/** Runs a program in the copy and gives what it printed. When it fails, the error has it. */
async function run(file: string, ...args: string[]) {
  try {
    const { stdout } = await execute(file, args, {
      cwd: root,
      env,
      signal: stopped.signal,
      maxBuffer: 64 * 1024 * 1024,
    });
    return stdout.trim();
  } catch (error) {
    const { stdout, stderr } = error as { stdout: string; stderr: string };
    throw new Error(
      `${file} ${args[0]} failed:\n${stdout.slice(-4000)}\n${stderr.slice(-4000)}`,
    );
  }
}

/** Copies the files git tracks or would track, so never .env.local. */
async function copyRepository() {
  const { stdout } = await execute(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    { cwd: repository, maxBuffer: 64 * 1024 * 1024 },
  );
  for (const file of stdout.split("\0").filter(Boolean)) {
    const from = path.join(repository, file);
    // Leaves out deleted files, and the link that shares the skills.
    if (!(await lstat(from).catch(() => null))?.isFile()) continue;
    await mkdir(path.dirname(at(file)), { recursive: true });
    await copyFile(from, at(file));
  }
}

/** Starts the app on a free port and gives its address. */
function start() {
  const started = spawn(
    process.execPath,
    [
      "node_modules/next/dist/bin/next",
      "start",
      "--hostname",
      "localhost",
      "--port",
      "0",
    ],
    { cwd: root, env, stdio: ["ignore", "pipe", "inherit"] },
  );
  app = started;
  return new Promise<string>((resolve, reject) => {
    let printed = "";
    started.stdout.on("data", (chunk) => {
      printed += chunk;
      const address = /http:\/\/localhost:\d+/.exec(printed)?.[0];
      if (address) resolve(address);
    });
    started.on("exit", () =>
      reject(new Error(`The app didn't start:\n${printed}`)),
    );
  });
}

const encode = (value: object) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

/**
 * The cookies of a signed-in person, the admin unless another, as Neon Auth's package makes them once it
 * has asked its server who is signed in. Only the app's own secret makes a
 * signature it accepts, and this app's was made for this run.
 */
function session(key: string, email = admin) {
  const now = new Date();
  const later = new Date(now.getTime() + 60 * 60_000);
  const dates = { createdAt: now, updatedAt: now };
  const claims = [
    encode({ alg: "HS256", typ: "JWT" }),
    encode({
      session: {
        id: "1",
        token: "1",
        userId: "1",
        expiresAt: later,
        ...dates,
      },
      user: {
        id: "1",
        email,
        emailVerified: true,
        name: "Ana",
        ...dates,
      },
      exp: Math.floor(later.getTime() / 1000),
    }),
  ].join(".");
  const signature = createHmac("sha256", key)
    .update(claims)
    .digest("base64url");
  return `${NEON_AUTH_SESSION_COOKIE_NAME}=1; ${NEON_AUTH_SESSION_DATA_COOKIE_NAME}=${claims}.${signature}`;
}

/** Opens a page as an admin and gives its HTML. */
async function open(page: string) {
  const response = await fetch(url + page, {
    headers: { cookie: session(secret) },
    redirect: "manual",
  });
  expect(response.status).toBe(200);
  return response.text();
}

beforeAll(async () => {
  root = await realpath(await mkdtemp(path.join(tmpdir(), "workbot-e2e-")));
  await copyRepository();
  // The store this repository was installed from has every package. On another
  // disk, pnpm would look for one there.
  const store = await execute("pnpm", ["store", "path"], { cwd: repository });
  await run(
    "pnpm",
    "install",
    `--store-dir=${store.stdout.trim()}`,
    "--offline",
    "--frozen-lockfile",
    "--ignore-scripts",
  );

  await writeFile(
    at("content/customers/cedar-books.json"),
    JSON.stringify(customer),
  );
  await writeFile(at("content/customers/cedar-books.rules"), "");
  await run(
    process.execPath,
    "--conditions=react-server",
    "e2e/approve-rule.ts",
    rule,
  );
  await writeFile(
    at("content/entities/book-club.json"),
    JSON.stringify(entity),
  );
  await run("pnpm", "generate");

  // What `pnpm build` runs, without pnpm in between, so it can be stopped.
  await run(process.execPath, "node_modules/next/dist/bin/next", "build");
  // One after another: an embedded database takes one program at a time.
  for (const [email, level] of [
    [admin, "admin"],
    [viewer, "viewer"],
  ]) {
    await run(
      process.execPath,
      "--conditions=react-server",
      "cli/users.ts",
      "add",
      email,
      level,
      level,
    );
  }
  serviceKey = (
    await run(
      process.execPath,
      "--conditions=react-server",
      "cli/users.ts",
      "service",
      "Reader",
      "viewer",
    )
  )
    .split("\n")
    .at(-1)!;
  url = await start();
}, 5 * 60_000);

afterAll(async () => {
  stopped.abort();
  if (app && app.exitCode === null && app.signalCode === null) {
    app.kill();
    await once(app, "exit");
  }
  if (root) await rm(root, { recursive: true, maxRetries: 5 });
}, 60_000);

it("serves a new customer from its files", async () => {
  const response = await fetch(url, { redirect: "manual" });
  expect(response.status).toBe(200);
  const home = await response.text();

  // The home page's own words: the header has the name on every page. React
  // puts a comment between the name and the rest.
  expect(home).toMatch(/PageTurner(<!-- -->)? is an enterprise workflow/);
  expect(home).not.toMatch(/WorkBot|Fieldstone|DeskBot|Harbor Dental/);
});

it("gives a ticket the team of a rule that was proposed and approved", async () => {
  expect(
    await readFile(at("content/customers/cedar-books.rules"), "utf8"),
  ).toContain(rule);

  const body = JSON.stringify({
    action: "opened",
    repository: { full_name: customer.ticketRepository },
    issue: {
      number: 1,
      title: "A parcel is late",
      body: null,
      state: "open",
      user: { login: "bo", id: 1 },
      assignees: [],
      labels: [],
      updated_at: new Date().toISOString(),
    },
  });
  const signature = createHmac("sha256", secret).update(body).digest("hex");
  const delivered = await fetch(`${url}/api/github-webhook`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-GitHub-Event": "issues",
      "X-Hub-Signature-256": `sha256=${signature}`,
    },
    body,
  });
  expect(delivered.status).toBe(200);

  const page = await open("/admin/tickets");
  // The title's cell, then the team's.
  expect(page).toMatch(/A parcel is late<\/a><\/td><td[^>]*>orders<\/td>/);
});

it("saves and shows a record of an entity that was generated", async () => {
  const api = `${url}/api/book-clubs`;
  const add = (cookie?: string) =>
    fetch(api, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(cookie && { cookie }),
      },
      body: JSON.stringify({ name: "Tuesday readers" }),
    });

  const list = (cookie?: string) =>
    fetch(api, { headers: { ...(cookie && { cookie }) } });

  for (const cookie of [undefined, session("another secret")]) {
    expect((await add(cookie)).status).toBe(401);
    expect((await list(cookie)).status).toBe(401);
  }
  // Real cookies, for someone the list doesn't have.
  expect((await list(session(secret, "eve@example.com"))).status).toBe(401);
  expect((await add(session(secret, viewer))).status).toBe(403);
  expect((await list(session(secret, viewer))).status).toBe(200);
  expect((await add(session(secret))).status).toBe(201);

  expect(await (await list(session(secret))).json()).toMatchObject({
    records: [{ name: "Tuesday readers" }],
  });
  expect(await open("/book-clubs")).toContain("Tuesday readers");
});

it("lets a service call the API with its key, and open no page", async () => {
  const send = (page: string, key: string, init: RequestInit = {}) =>
    fetch(url + page, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${key}`,
      },
      redirect: "manual",
    });
  const add = { method: "POST", body: JSON.stringify({ name: "Mystery" }) };

  expect((await send("/api/book-clubs", serviceKey)).status).toBe(200);
  expect((await send("/api/book-clubs", serviceKey, add)).status).toBe(403);
  expect((await send("/api/book-clubs", `${serviceKey}x`)).status).toBe(401);
  expect(
    (await send("/book-clubs", serviceKey)).headers.get("location"),
  ).toMatch(/sign-in/);
  expect(await open("/admin/users")).toContain(serviceKey.slice(-4));
});
