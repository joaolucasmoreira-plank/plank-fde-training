import { readFileSync } from "node:fs";

import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Two customers on one database (src/lib/schema.ts), each with a build of its
// own, as 2 deployments with the same DATABASE_URL would be.

const fieldstone = "fieldstone-supply";
const harbor = "harbor-dental";

const cache = globalThis as { workbotDatabase?: unknown };
let shared: unknown;
let db: PGlite;

beforeEach(async () => {
  shared = cache.workbotDatabase;
  db = await PGlite.create("memory://", { extensions: { vector } });
  vi.spyOn(PGlite, "create").mockResolvedValue(db as never);
});

afterEach(async () => {
  cache.workbotDatabase = shared;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.resetModules();
  await db.close();
});

/** Opens the database as a customer's build does, on a new connection. */
async function openAs(customer: string) {
  vi.stubEnv("CUSTOMER", customer);
  vi.resetModules();
  cache.workbotDatabase = undefined;
  await db.query("reset role");
  const { query } = await import("./db");
  await query("select 1");
  return query;
}

/** Goes on as another customer that has opened the database before. */
async function continueAs(tenant: string | undefined) {
  await db.query("select set_config('app.tenant', $1, false)", [tenant ?? ""]);
}

const rowsOf = async (text: string) => (await db.query(text)).rows;

const request = (team: string) =>
  `insert into requests (title, details, team, priority)
   values ('For ${team}', 'Details.', '${team}', 'normal')`;

describe("two customers on one database", () => {
  it.each([
    [fieldstone, "it", harbor, "billing"],
    [harbor, "billing", fieldstone, "it"],
  ])(
    "each read only their own rows, when %s comes first",
    async (first, firstTeam, second, secondTeam) => {
      await (
        await openAs(first)
      )(request(firstTeam));
      const query = await openAs(second);
      expect(await query("select * from requests")).toEqual([]);
      expect(await query("select * from shared_tickets")).toEqual([]);

      await query(request(secondTeam));
      await expect(query(request(firstTeam))).rejects.toThrow("team_check");
      expect(await query("select team, tenant from requests")).toEqual([
        { team: secondTeam, tenant: second },
      ]);

      // The first one still opens, and changes and deletes only its own.
      const again = await openAs(first);
      await again("update requests set title = 'Changed'");
      expect(await again("select title, tenant from shared_tickets")).toEqual([
        { title: "Changed", tenant: first },
      ]);
      await again("delete from requests");
      await continueAs(second);
      expect(
        await rowsOf(`select requests.title, shared_tickets.title as ticket
          from requests, shared_tickets`),
      ).toEqual([{ title: `For ${secondTeam}`, ticket: `For ${secondTeam}` }]);
    },
  );

  it("each delete only their own old data", async () => {
    const old = `insert into traces (person, name, prompt, model, ok, created_at)
      values ('ana@example.com', 'chat', 'p@1', 'm', true, now() - interval '91 days')`;
    await (
      await openAs(fieldstone)
    )(old);
    await (
      await openAs(harbor)
    )(old);
    const { deleteOld } = await import("./retention");
    expect(await deleteOld("traces")).toBe(1);

    await db.query("reset role");
    expect(await rowsOf("select tenant from traces")).toEqual([
      { tenant: fieldstone },
    ]);
  });

  it("can take a new team with the same name as its customer", async () => {
    // A customer called "legal", first without a team of that name, then with.
    const teams: string[] = [];
    vi.doMock("./customer", () => ({ teams }));
    vi.stubEnv("CUSTOMER", "legal");
    const open = async (...names: string[]) => {
      vi.resetModules();
      teams.splice(0, teams.length, ...names);
      const { schema } = await import("./schema");
      await db.query("select set_config('app.tenant', 'legal', false)");
      for (const statement of schema) await db.query(statement);
    };
    try {
      await open("it");
      await expect(db.query(request("legal"))).rejects.toThrow("team_check");
      await open("it", "legal");
      await db.query(request("legal"));
    } finally {
      vi.doUnmock("./customer");
    }
  });

  it("keep separate copies of the same issue, prompt, contact and message", async () => {
    const save = async (customer: string) => {
      await openAs(customer);
      const { saveTickets } = await import("./tickets");
      const { versions, addVersion } = await import("./prompts");
      const { notify } = await import("./notify");
      const { giveRole } = await import("./roles");
      await saveTickets([
        {
          id: "github#1",
          title: `${customer}'s`,
          body: "",
          state: "open",
          assignee: null,
          labels: [],
          team: null,
          changes: [],
          link: `https://github.com/${customer}/tickets/issues/1`,
          updatedAt: "2026-12-31T10:00:00Z",
          original: {},
          people: [{ login: "ana", from: customer }],
        } as never,
      ]);
      await versions("workbot/system", `${customer}'s prompt`);
      await addVersion("workbot/system", `${customer}'s second`, "New");
      await notify("ana@example.com", customer, "/", "same-key");
      await giveRole("ana@example.com", "same-role", customer);
    };
    await save(fieldstone);
    await save(harbor);

    for (const customer of [fieldstone, harbor]) {
      await continueAs(customer);
      expect(await rowsOf("select id, title from shared_tickets")).toEqual([
        { id: "github#1", title: `${customer}'s` },
      ]);
      expect(
        await rowsOf("select id, original->>'from' as from from contacts"),
      ).toEqual([{ id: "github#ana", from: customer }]);
      expect(
        await rowsOf("select version, text from prompts order by version"),
      ).toEqual([
        { version: 1, text: `${customer}'s prompt` },
        { version: 2, text: `${customer}'s second` },
      ]);
      expect(await rowsOf("select message, key from notifications")).toEqual([
        { message: customer, key: "same-key" },
      ]);
      expect(await rowsOf("select given_by from roles")).toEqual([
        { given_by: customer },
      ]);
    }
  });

  it("each have people, services and keys of their own", async () => {
    await openAs(fieldstone);
    const { addPerson } = await import("./people");
    const { addService, serviceOf } = await import("./services");
    const ana = { email: "ana@example.com", name: "Ana" };
    await addPerson({ ...ana, level: "admin" });
    const intake = { name: "Intake", level: "admin" as const };
    const key = await addService(intake, null, ana.email);
    expect(await serviceOf(key)).toMatchObject(intake);

    await openAs(harbor);
    const people = await import("./people");
    const services = await import("./services");
    expect(await people.personOf(ana.email)).toBeNull();
    expect(await services.listServices()).toEqual([]);
    expect(await services.serviceOf(key)).toBe("unknown");
    // The same email and name are free here.
    await people.addPerson({ ...ana, level: "viewer" });
    await services.addService({ ...intake, level: "viewer" }, 7, "terminal");
    expect(await services.listServices()).toHaveLength(1);
  });

  it("search only their own copy of the same document", async () => {
    const path = "policies/customer-refunds";
    const paths = async () => {
      // Each server process checks the index on its first search.
      delete (globalThis as { workbotKnowledgeBuild?: unknown })
        .workbotKnowledgeBuild;
      const { find } = await import("./knowledge");
      const { hits } = await find("customer refunds");
      return hits.map((hit) => hit.path);
    };
    await openAs(fieldstone);
    expect(await paths()).toContain(path);
    const query = await openAs(harbor);
    expect(await query("select * from chunks")).toEqual([]);
    expect(await paths()).toContain(path);

    // Harbor Dental's copy stops mentioning refunds; the other's still does.
    await query("update chunks set title = 'x', heading = null, text = 'x'");
    expect(await paths()).toEqual([]);
    await openAs(fieldstone);
    expect(await paths()).toContain(path);
  });
});

describe("a connection", () => {
  it("can't write a row for another customer", async () => {
    const query = await openAs(fieldstone);
    await query("insert into notes (content) values ('Ours')");

    await expect(
      query(`insert into notes (content, tenant) values ('x', '${harbor}')`),
    ).rejects.toThrow("row-level security");
    await expect(
      query(`update notes set tenant = '${harbor}'`),
    ).rejects.toThrow("row-level security");
  });

  it("without a customer reads and writes nothing", async () => {
    const query = await openAs(fieldstone);
    await query("insert into notes (content) values ('Ours')");
    const refused = async () => {
      expect(await query("select * from notes")).toEqual([]);
      expect(await query("delete from notes returning id")).toEqual([]);
      for (const row of [
        "(content) values ('x')",
        "(content, tenant) values ('x', '')",
      ]) {
        await expect(query(`insert into notes ${row}`)).rejects.toThrow();
      }
    };

    await continueAs("");
    await refused();
    await db.query("reset app.tenant");
    await refused();
    await continueAs(fieldstone);
    expect(await query("select content from notes")).toEqual([
      { content: "Ours" },
    ]);
  });

  it("runs as a role the policy always applies to", async () => {
    const query = await openAs(fieldstone);

    expect(
      await query(`select rolname, rolsuper, rolbypassrls, rolcreaterole, rolcanlogin
        from pg_roles where rolname = current_user`),
    ).toEqual([
      {
        rolname: "workbot_app",
        rolsuper: false,
        rolbypassrls: false,
        rolcreaterole: false,
        rolcanlogin: false,
      },
    ]);
    await expect(query("truncate notes")).rejects.toThrow("permission denied");
    await expect(
      query("alter table notes disable row level security"),
    ).rejects.toThrow("must be owner");
  });
});

/** What a table needs, for each that lacks some of it. */
const unprotected = `
  select relname from pg_class
  where relnamespace = 'public'::regnamespace and relkind in ('r', 'p') and not (
    relrowsecurity and relforcerowsecurity
    and (select count(*) = 1 and bool_and(
      polcmd = '*' and polpermissive and polwithcheck is null and polroles = '{0}'
      and pg_get_expr(polqual, polrelid) like '%tenant = %app.tenant%'
    ) from pg_policy where polrelid = pg_class.oid)
    and exists (
      select from pg_attribute where attrelid = pg_class.oid
        and attname = 'tenant' and attnotnull and atthasdef
    )
  )`;

/** The unique keys that lack the tenant, but for those on one random or numbered id. */
const sharedKeys = `
  select indexrelid::regclass::text as name
  from pg_index join pg_class on pg_class.oid = indrelid
  where relnamespace = 'public'::regnamespace and indisunique and not exists (
    select from pg_attribute where attrelid = indrelid
      and attnum = any (indkey)
      and (attname = 'tenant' or indnkeyatts = 1
        and (atttypid = 'uuid'::regtype or attidentity <> ''))
  )`;

describe("every table", () => {
  it("is in the security page's list of what is stored", async () => {
    await openAs(fieldstone);
    const { rows: tables } = await db.query<{ name: string }>(
      `select relname as name from pg_class
       where relnamespace = 'public'::regnamespace and relkind in ('r', 'p')`,
    );
    const page = readFileSync("docs/security.md", "utf8");
    // The middle column of the table under "## Data".
    const [data] = page.split(/^## Data$/m)[1].split(/^## /m);
    const listed = data
      .split("\n")
      .flatMap((row) => row.split("|")[2]?.match(/\w+(?=`)/g) ?? []);
    // It may also list a table the code no longer makes: its rows stay.
    expect(
      tables.map(({ name }) => name).filter((name) => !listed.includes(name)),
    ).toEqual([]);
  });

  it("is protected, and has the tenant in its keys", async () => {
    const query = await openAs(fieldstone);
    expect(await query(unprotected)).toEqual([]);
    expect(await query(sharedKeys)).toEqual([]);

    // The checks find a table that lacks it.
    await db.query("reset role");
    await db.query("create table bare (name text primary key)");
    expect(await rowsOf(unprotected)).toEqual([{ relname: "bare" }]);
    expect(await rowsOf(sharedKeys)).toEqual([{ name: "bare_pkey" }]);
  });
});

/** Takes the database back to how it was before the tenants, with its rows. */
async function downgrade() {
  await db.query("reset role");
  // Its keys, without the tenant.
  const keys = await rowsOf(
    `select conrelid::regclass::text as table, conname as name,
       replace(pg_get_constraintdef(oid), 'tenant, ', '') as definition
     from pg_constraint
     where connamespace = 'public'::regnamespace and contype in ('p', 'u')
       and pg_get_constraintdef(oid) like '%(tenant, %'`,
  );
  const tables = await rowsOf(
    `select relname as name from pg_class
     where relnamespace = 'public'::regnamespace and relkind = 'r'`,
  );
  for (const { name } of tables as { name: string }[]) {
    await db.exec(`drop policy tenant on ${name};
      alter table ${name} no force row level security,
        disable row level security, drop column tenant cascade;`);
  }
  for (const key of keys as Record<string, string>[]) {
    await db.query(
      `alter table ${key.table} add constraint ${key.name} ${key.definition}`,
    );
  }
  await db.exec(`
    create unique index notifications_key_idx on notifications (key);
    alter table requests add constraint requests_team_check
      check (team in ('operations', 'engineering', 'finance', 'people', 'it', 'support'));
    alter table traces rename column person to tenant;
    create or replace function save_request_ticket() returns trigger
    language plpgsql as $$
    begin
      insert into shared_tickets (id, source, title, body, state, link, updated_at)
      values ('workbot#' || new.id, 'workbot', new.title, '', 'open', '/', now())
      on conflict (id) do nothing;
      return null;
    end $$;
    reassign owned by workbot_app to current_user;
    drop owned by workbot_app;
    drop role workbot_app;
  `);
}

describe("a database from before the tenants", () => {
  it("keeps every row, as this customer's, and opens again unchanged", async () => {
    const before = await openAs(fieldstone);
    await before(request("it"));
    await before(`insert into traces (person, name, prompt, model, ok)
      values ('ana@example.com', 'chat', 'p@1', 'm', true)`);
    await before(
      `insert into roles (email, role, given_by) values ('a@b.co', 'r', 'c')`,
    );
    await downgrade();
    expect(await rowsOf("select tenant from traces")).toEqual([
      { tenant: "ana@example.com" },
    ]);

    const query = await openAs(fieldstone);

    const saved = () =>
      Promise.all([
        query("select xmin::text, title, tenant from requests"),
        query("select xmin::text, title, tenant from shared_tickets"),
        query("select xmin::text, person, tenant from traces"),
        query("select xmin::text, email, tenant from roles"),
        // Each table's definition, which nothing should touch again.
        query(`select xmin::text, relname from pg_class
          where relnamespace = 'public'::regnamespace and relkind = 'r'
          order by relname`),
      ]);
    const first = await saved();
    const tenant = fieldstone;
    expect(first.slice(0, 4)).toMatchObject([
      [{ title: "For it", tenant }],
      [{ title: "For it", tenant }],
      [{ person: "ana@example.com", tenant }],
      [{ email: "a@b.co", tenant }],
    ]);
    expect(await query(unprotected)).toEqual([]);
    expect(await query(sharedKeys)).toEqual([]);

    await query("update requests set title = 'New'");
    expect(await query("select title from shared_tickets")).toEqual([
      { title: "New" },
    ]);

    const opened = await saved();
    await openAs(fieldstone);
    expect(await saved()).toEqual(opened);
  });
});
