import { config } from "./config.ts";
import { kinds } from "./document-model.ts";
import { inboxStatuses } from "./inbox-options.ts";
import { teams } from "./customer.ts";
import { entities } from "./entities.ts";
import { tableStatements } from "./entity.ts";
import { levels } from "./levels.ts";
import { priorities, statuses } from "./requests/options.ts";

// The database schema, run in order every time the database opens. Each
// statement must be idempotent: safe to run again on a database that already
// has it. To change a table later, add a new statement (such as
// `alter table ... add column if not exists ...`) instead of editing one here.

// From the checked file, not options.ts: these go into the SQL as they are.

const oneOf = (values: readonly string[]) =>
  values.map((value) => `'${value}'`).join(", ");

/** The customer a connection works for, or null when it names none. */
const connectionTenant = `nullif(current_setting(''app.tenant'', true), '''')`;

const teamCheck = `requests_team_check_${config.customer}`;

/**
 * The unique keys that two customers could both have, each with its table, its
 * kind and its columns. The tenant joins them below, so name it in every
 * `on conflict`. A key on a random or numbered id doesn't need it.
 */
const naturalKeys = [
  ["rate_limits_pkey", "rate_limits", "primary key", "key, window_start"],
  ["memories_asker_text_key", "memories", "unique", "asker, text"],
  ["memory_resets_pkey", "memory_resets", "primary key", "asker"],
  ["chunks_pkey", "chunks", "primary key", "path, position"],
  ["notifications_key_idx", "notifications", "index", "key"],
  ["prompts_pkey", "prompts", "primary key", "name, version"],
  ["tickets_pkey", "tickets", "primary key", "source, number"],
  ["syncs_pkey", "syncs", "primary key", "source"],
  ["filings_pkey", "filings", "primary key", "source, kind, key"],
  ["shared_tickets_pkey", "shared_tickets", "primary key", "id"],
  ["contacts_pkey", "contacts", "primary key", "id"],
  ["page_copies_pkey", "page_copies", "primary key", "person, url_hash"],
  ["roles_pkey", "roles", "primary key", "email, role"],
  ["people_pkey", "people", "primary key", "email"],
  ["github_tokens_pkey", "github_tokens", "primary key", "email"],
  ["services_name_key_key", "services", "unique", "name_key"],
  [
    "ticket_drafts_key_idx",
    "ticket_drafts",
    "index",
    "person, tool, (input->>''key'')",
  ],
] as const;

export const schema: readonly string[] = [
  // pgvector, for the knowledge base's embeddings. Neon has it; a Homebrew
  // Postgres needs `brew install pgvector`; PGlite loads it in src/lib/db.ts.
  `create extension if not exists vector`,
  `create table if not exists requests (
    id uuid primary key default gen_random_uuid(),
    title text not null check (char_length(title) between 1 and 120),
    details text not null check (char_length(details) between 1 and 2000),
    team text not null,
    priority text not null check (priority in (${oneOf(priorities)})),
    status text not null default 'open' check (status in (${oneOf(statuses)})),
    created_at timestamptz not null default now(),
    -- Breaks ties between requests filed in the same instant: an embedded
    -- database keeps time only to the millisecond.
    seq bigint generated always as identity
  )`,
  `create index if not exists requests_created_at_idx
    on requests (created_at desc, seq desc)`,
  // Notes the save_note tool keeps for the model.
  `create table if not exists notes (
    id uuid primary key default gen_random_uuid(),
    content text not null check (char_length(content) between 1 and 10000),
    created_at timestamptz not null default now()
  )`,
  // How many times each person did something rate-limited in a window
  // (src/lib/rate-limit.ts). Old windows are deleted as new ones start.
  `create table if not exists rate_limits (
    key text not null,
    window_start timestamptz not null,
    count integer not null check (count > 0),
    primary key (key, window_start)
  )`,
  // What WorkBot remembers about each signed-in person (src/lib/memory.ts),
  // filed under their email. The same sentence twice is one memory.
  `create table if not exists memories (
    asker text not null,
    kind text not null check (kind in ('preference', 'fact')),
    text text not null check (char_length(text) between 1 and 300),
    created_at timestamptz not null default now(),
    -- Breaks ties between facts kept in the same instant, as in requests.
    seq bigint generated always as identity,
    unique (asker, text)
  )`,
  `create index if not exists memories_asker_created_at_idx
    on memories (asker, created_at desc, seq desc)`,
  // Each memory's id, so the settings page can forget one (src/lib/memory.ts).
  // Rows kept before it each get their own.
  `alter table memories
    add column if not exists id uuid not null default gen_random_uuid()`,
  `create unique index if not exists memories_id_idx on memories (id)`,
  // When each person last asked WorkBot to forget everything, so an exchange
  // that started before then can't fill their memory again
  // (src/lib/memory.ts).
  `create table if not exists memory_resets (
    asker text primary key,
    reset_at timestamptz not null
  )`,
  // The knowledge base, one row per chunk (src/lib/knowledge.ts): a
  // document's opening, or one of its `##` sections. `path` is
  // <section>/<slug>, and `hash` the document's, so an unchanged document is
  // skipped on the next sync. `tsv` is the chunk's words, stemmed in English
  // so "expenses" matches "expense". `embedding` is voyage-3.5's, 1,024
  // numbers, or null when the index was built without a Voyage key.
  `create table if not exists chunks (
    path text not null,
    position integer not null check (position >= 0),
    section text not null,
    slug text not null,
    title text not null,
    heading text,
    text text not null,
    hash text not null,
    tsv tsvector generated always as (
      to_tsvector('english', title || ' ' || coalesce(heading, '') || ' ' || text)
    ) stored,
    embedding vector(1024),
    primary key (path, position)
  )`,
  `create index if not exists chunks_tsv_idx on chunks using gin (tsv)`,
  // The reports of a request's investigations (src/lib/reports.ts), deleted
  // with it. `report` is the text the page shows, findings and sources
  // included; `findings` the findings as saved, each a text and its source;
  // `dollars` what the investigation cost. The page shows the latest.
  `create table if not exists reports (
    id uuid primary key default gen_random_uuid(),
    request_id uuid not null references requests (id) on delete cascade,
    report text not null,
    findings jsonb not null check (jsonb_typeof(findings) = 'array'),
    dollars double precision not null check (dollars >= 0),
    created_at timestamptz not null default now(),
    -- Breaks ties between reports saved in the same instant, as in requests.
    seq bigint generated always as identity
  )`,
  `create index if not exists reports_request_id_created_at_idx
    on reports (request_id, created_at desc, seq desc)`,
  // The request's title and details as each report investigated them, so the
  // page can say when a report predates an edit (src/lib/reports.ts).
  `alter table reports
    add column if not exists question text not null default ''`,
  // Recordings attached to a request (src/lib/recordings.ts), deleted with
  // it. The video itself is never stored: `scenes` holds the model's note on
  // each frame, `summary` the timeline merged from them, and later questions
  // are answered from the notes alone. `seconds` is the recording's length.
  `create table if not exists recordings (
    id uuid primary key default gen_random_uuid(),
    request_id uuid not null references requests (id) on delete cascade,
    name text not null,
    seconds double precision not null check (seconds >= 0),
    scenes jsonb not null check (jsonb_typeof(scenes) = 'array'),
    summary jsonb not null check (jsonb_typeof(summary) = 'array'),
    created_at timestamptz not null default now(),
    seq bigint generated always as identity
  )`,
  `create index if not exists recordings_request_id_created_at_idx
    on recordings (request_id, created_at, seq)`,
  // The documents a request was filed from (src/lib/documents.ts), deleted
  // with it. The file itself is never stored: `data` is the record WorkBot
  // read, of the `kind`'s schema in src/lib/document-model.ts, `confidence`
  // each top-level field's score from 0 to 1, and `review` the fields to check.
  `create table if not exists documents (
    id uuid primary key default gen_random_uuid(),
    request_id uuid not null references requests (id) on delete cascade,
    kind text not null check (kind in (${oneOf(kinds)})),
    name text not null check (char_length(name) between 1 and 200),
    data jsonb not null check (jsonb_typeof(data) = 'object'),
    confidence jsonb not null check (jsonb_typeof(confidence) = 'object'),
    review jsonb not null check (jsonb_typeof(review) = 'array'),
    created_at timestamptz not null default now(),
    seq bigint generated always as identity
  )`,
  `create index if not exists documents_request_id_created_at_idx
    on documents (request_id, created_at, seq)`,
  // The inbox item a document was filed from, so two overlapping attempts to
  // file one item can't both succeed: the index refuses the second. No foreign
  // key, since tests empty `inbox` on its own. Null for other documents.
  `alter table documents add column if not exists item_id uuid`,
  `create unique index if not exists documents_item_id_idx
    on documents (item_id)`,
  // Documents waiting to be filed by the document-approval workflow
  // (src/inngest/document-approval.ts), with the uploaded file itself. Each
  // step writes its outcome here, so pages read an item's status from the
  // database, not from Inngest. `data` is the record WorkBot read, of the
  // `kind`'s schema, once it's read; `request_id` the request it became.
  `create table if not exists inbox (
    id uuid primary key default gen_random_uuid(),
    name text not null check (char_length(name) between 1 and 200),
    uploader text not null check (char_length(uploader) between 3 and 320),
    media_type text not null,
    file bytea not null,
    status text not null default 'received'
      check (status in (${oneOf(inboxStatuses)})),
    kind text check (kind in (${oneOf(kinds)})),
    data jsonb check (jsonb_typeof(data) = 'object'),
    confidence jsonb check (jsonb_typeof(confidence) = 'object'),
    review jsonb check (jsonb_typeof(review) = 'array'),
    request_id uuid references requests (id) on delete set null,
    error text,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    seq bigint generated always as identity
  )`,
  // Null once it has been kept for its time (src/lib/retention.ts).
  `do $$
  begin
    if exists (
      select from pg_attribute
      where attrelid = 'inbox'::regclass and attname = 'file' and attnotnull
    ) then
      alter table inbox alter column file drop not null;
    end if;
  end
  $$`,
  `create index if not exists inbox_created_at_idx
    on inbox (created_at desc, seq desc)`,
  // The messages a mail or chat integration would send. Nothing sends them yet.
  `create table if not exists notifications (
    id uuid primary key default gen_random_uuid(),
    recipient text not null check (char_length(recipient) between 3 and 320),
    message text not null check (char_length(message) between 1 and 1000),
    link text not null check (link like '/%'),
    created_at timestamptz not null default now(),
    seq bigint generated always as identity
  )`,
  `create index if not exists notifications_recipient_created_at_idx
    on notifications (recipient, created_at, seq)`,
  // The outbox on the inbox page reads the newest messages first.
  `create index if not exists notifications_created_at_idx
    on notifications (created_at desc, seq desc)`,
  // A message's key, such as "<item id>:filed", so a retried step that
  // writes it again adds nothing. Postgres lets any number of rows have none.
  `alter table notifications add column if not exists key text
    check (char_length(key) between 1 and 200)`,
  `create unique index if not exists notifications_key_idx
    on notifications (key)`,
  // Every model call (src/lib/tracing.ts): whose it was, what it was for, and
  // what it cost. Tokens are null when the call ended before the API counted
  // them, and dollars when there are none or the model has no known price.
  // `input` is the whole prompt; `cached`, read from the cache, is part of it.
  `create table if not exists traces (
    id uuid primary key default gen_random_uuid(),
    person text not null,
    name text not null,
    prompt text not null,
    model text not null,
    input integer,
    output integer,
    cached integer,
    dollars double precision,
    ms integer,
    ok boolean not null,
    stopped boolean not null default false,
    error text,
    created_at timestamptz not null default now(),
    seq bigint generated always as identity
  )`,
  `create index if not exists traces_created_at_idx
    on traces (created_at desc, seq desc)`,
  // `person` was called `tenant` until a tenant was a customer. It asks whether
  // `person` is missing: every table gets a `tenant` column below, so on the
  // next open one would be there to rename again.
  `do $$
  begin
    if not exists (
      select from pg_attribute
      where attrelid = 'traces'::regclass and attname = 'person'
    ) then
      alter table traces rename column tenant to person;
    end if;
  end
  $$`,
  // Whether the call answered for a model that was down.
  `alter table traces
    add column if not exists fallback boolean not null default false`,
  // Whether personal data in its error was replaced (src/lib/redact.ts). False
  // for the rows from before that, which are cleaned when the database opens.
  `alter table traces
    add column if not exists redacted boolean not null default false`,
  `create index if not exists traces_unredacted_idx
    on traces (id) where error is not null and not redacted`,
  // The versions of each prompt and their shares of traffic
  // (src/lib/prompts.ts).
  `create table if not exists prompts (
    name text not null,
    version integer not null check (version > 0),
    text text not null check (char_length(text) between 1 and 10000),
    note text not null check (char_length(note) between 1 and 200),
    share integer not null default 0 check (share between 0 and 100),
    created_at timestamptz not null default now(),
    primary key (name, version)
  )`,
  // The copy of the customer's tickets (src/lib/tickets.ts). `source` is the
  // GitHub repository, as "owner/name", and `updated_at` when the ticket last
  // changed there, not when it was copied.
  `create table if not exists tickets (
    source text not null,
    number integer not null check (number > 0),
    title text not null,
    body text not null,
    state text not null check (state in ('open', 'closed')),
    assignee text,
    labels jsonb not null check (jsonb_typeof(labels) = 'array'),
    link text not null,
    updated_at timestamptz not null,
    primary key (source, number)
  )`,
  `create index if not exists tickets_source_updated_at_idx
    on tickets (source, updated_at desc, number desc)`,
  // When each source's tickets were last pulled to the end.
  `create table if not exists syncs (
    source text primary key,
    pulled_at timestamptz not null
  )`,
  // The tickets and comments WorkBot wrote (src/lib/filings.ts), one row per
  // key. `link` is null until the write is known to have worked: `claimed_at`
  // is then when it started, or null when nobody knows how it ended. For a
  // comment, `ticket` is the one it goes on, known from the start.
  `create table if not exists filings (
    source text not null,
    kind text not null check (kind in ('ticket', 'comment')),
    key text not null check (key ~ '^[A-Za-z0-9._-]{1,64}$'),
    ticket integer check (ticket > 0),
    link text,
    created_at timestamptz not null default now(),
    claimed_at timestamptz default now(),
    primary key (source, kind, key),
    check (link is null or ticket is not null)
  )`,
  // The tickets and comments the admin assistant prepared and a person hasn't
  // sent yet (src/lib/ticket-drafts.ts): the tool that will write it, its
  // input, and the text they were shown. Kept for about a day.
  `create table if not exists ticket_drafts (
    id uuid primary key default gen_random_uuid(),
    person text not null,
    tool text not null check (tool in ('file_ticket', 'comment_on_ticket')),
    input jsonb not null,
    preview text not null,
    created_at timestamptz not null default now()
  )`,
  `create unique index if not exists ticket_drafts_key_idx
    on ticket_drafts (person, tool, (input->>'key'))`,
  // Every ticket in one shape, whatever its source (src/lib/tickets.ts): a
  // GitHub issue, `github#<number>`, or a request, `workbot#<its id>`.
  // `updated_at` is when it last changed there. `original` is the source's own
  // record, or null for a ticket copied before it was kept, until the next
  // pull. `changes` lists what rules changed. The rules are
  // in src/lib/rules.ts.
  `create table if not exists shared_tickets (
    id text primary key,
    source text not null check (source in ('github', 'workbot')),
    title text not null,
    body text not null,
    state text not null check (state in ('open', 'closed')),
    assignee text,
    labels jsonb not null default '[]' check (jsonb_typeof(labels) = 'array'),
    team text,
    link text not null,
    updated_at timestamptz not null,
    original jsonb check (jsonb_typeof(original) = 'object'),
    changes jsonb not null default '[]' check (jsonb_typeof(changes) = 'array'),
    check (id like source || '#%')
  )`,
  `create index if not exists shared_tickets_source_updated_at_idx
    on shared_tickets (source, updated_at desc)`,
  // The people and companies on GitHub's tickets and in documents
  // (src/lib/contacts.ts). `original` is what the source says about them, and
  // `changes` as in shared_tickets. No foreign key: a contact stays after its
  // request and document are deleted.
  `create table if not exists contacts (
    id text primary key,
    source text not null check (source in ('github', 'document')),
    name text,
    company text,
    email text check (email = lower(email)),
    phone text,
    original jsonb not null check (jsonb_typeof(original) = 'object'),
    changes jsonb not null default '[]' check (jsonb_typeof(changes) = 'array'),
    check (id like source || '#%'),
    check (coalesce(name, company, email, phone) is not null)
  )`,
  // Whether a document's contact was saved. src/lib/db.ts saves those of the
  // documents from before, as it opens.
  `alter table documents
    add column if not exists contact_saved boolean not null default false`,
  // When the last nightly reconciliation finished.
  `alter table syncs add column if not exists reconciled_at timestamptz`,
  // What reached the copy of GitHub's tickets, and how (src/lib/tickets.ts):
  // `saved` for a change that arrived, `missed` for one only the
  // reconciliation found, and `gone` for a ticket GitHub no longer has. `lag`
  // is the seconds from the change to its arrival. `gone` has none.
  `create table if not exists ticket_log (
    id bigint generated always as identity primary key,
    ticket text not null,
    via text not null check (via in ('webhook', 'pull', 'reconciliation')),
    event text not null check (event in ('saved', 'missed', 'gone')),
    lag integer check (lag >= 0),
    created_at timestamptz not null default now(),
    check ((event = 'gone') = (lag is null))
  )`,
  `create index if not exists ticket_log_created_at_idx
    on ticket_log (created_at)`,
  // The web pages each person had WorkBot read (src/lib/page-cache.ts), as
  // text, for a day. A link can hold a private key, so only its hash is kept.
  `create table if not exists page_copies (
    person text not null,
    url_hash text not null,
    text text not null,
    fetched_at timestamptz not null,
    primary key (person, url_hash)
  )`,
  // How each read of a page went: `hit` for a fresh copy, `stale` for an old
  // one, with its age in seconds, and `miss` for none. Never which page, or
  // whose.
  `create table if not exists page_reads (
    id bigint generated always as identity primary key,
    outcome text not null check (outcome in ('hit', 'stale', 'miss')),
    age integer check (age >= 0),
    created_at timestamptz not null default now(),
    check ((outcome = 'miss') = (age is null))
  )`,
  `create index if not exists page_reads_created_at_idx
    on page_reads (created_at)`,
  // Who holds each role of the customer's file (src/lib/roles.ts).
  `create table if not exists roles (
    email text not null,
    role text not null,
    given_by text not null,
    given_at timestamptz not null default now(),
    primary key (email, role)
  )`,
  // Who may sign in, and what they may do (src/lib/people.ts).
  `create table if not exists people (
    email text primary key check (email = lower(email)),
    name text not null,
    level text not null check (level in (${oneOf(levels)})),
    added_at timestamptz not null default now()
  )`,
  // The programs that may call the API, and their keys (src/lib/services.ts).
  // Only a key's hash is kept.
  `create table if not exists services (
    id uuid primary key default gen_random_uuid(),
    name text not null,
    name_key text not null generated always as (lower(name)) stored unique,
    level text not null check (level in (${oneOf(levels)})),
    added_at timestamptz not null default now()
  )`,
  `create table if not exists service_keys (
    id uuid primary key default gen_random_uuid(),
    service uuid not null references services on delete cascade,
    hash text not null,
    last4 text not null,
    issued_by text not null,
    issued_at timestamptz not null default now(),
    expires_at timestamptz,
    last_used_at timestamptz,
    revoked_at timestamptz
  )`,
  `create index if not exists service_keys_hash_idx on service_keys (hash)`,
  // The GitHub token an admin connected (src/lib/github-tokens.ts), sealed with
  // a key that is never in the database: `key_id` is that key's fingerprint.
  `create table if not exists github_tokens (
    email text primary key,
    sealed text not null,
    key_id text not null,
    last4 text not null,
    connected_at timestamptz not null default now()
  )`,
  // Someone who is removed, or stops being an admin, may have copied the keys
  // they issued, so those end with it. A trigger, since it sees the keys that
  // were being issued as the change waited for its turn.
  `create or replace function revoke_issued_keys() returns trigger
  language plpgsql as $function$
  begin
    if tg_op = 'UPDATE' and new.level = 'admin' then return null; end if;
    update service_keys set revoked_at = now()
    where tenant = old.tenant and issued_by = old.email and revoked_at is null;
    return null;
  end
  $function$`,
  `do $do$ begin
    if not exists (
      select from pg_trigger
      where tgrelid = 'people'::regclass and tgname = 'people_revoke_keys'
    ) then
      create trigger people_revoke_keys after update or delete on people
        for each row when (old.level = 'admin')
        execute function revoke_issued_keys();
    end if;
  end $do$`,
  // Their GitHub token is deleted too. A function of its own: an older version
  // that opens this database puts its own `revoke_issued_keys` back.
  `create or replace function delete_github_token() returns trigger
  language plpgsql as $function$
  begin
    if tg_op = 'UPDATE' and new.level = 'admin' then return null; end if;
    delete from github_tokens where tenant = old.tenant and email = old.email;
    return null;
  end
  $function$`,
  `do $do$ begin
    if not exists (
      select from pg_trigger
      where tgrelid = 'people'::regclass and tgname = 'people_delete_github_token'
    ) then
      create trigger people_delete_github_token after update or delete on people
        for each row when (old.level = 'admin')
        execute function delete_github_token();
    end if;
  end $do$`,
  // What people tell WorkBot about themselves, the pages they had it read, the
  // roles they hold, the list of people itself, the services' keys and the
  // GitHub tokens stay out of the database MCP server's reach
  // (mcp/database-role.sql), even though the role's default
  // privileges let it read every new table.
  `do $$
  begin
    if exists (select from pg_roles where rolname = 'workbot_readonly') then
      revoke all on memories, memory_resets, page_copies, roles, people, service_keys, github_tokens from workbot_readonly;
    end if;
  end
  $$`,
  // The tables `pnpm generate` makes, from content/entities.
  ...entities.flatMap(tableStatements),
  // Keeps each customer's rows apart, in every table above. A row's `tenant` is
  // its customer: it defaults to the connection's `app.tenant`, and the policy
  // shows a connection only its own rows and refuses any other. An unset or
  // empty `app.tenant` is null, so that connection reads and writes nothing.
  // The app queries as `workbot_app` (src/lib/db.ts), which owns nothing. It
  // can't truncate, since that ignores the policy. Each change is made only
  // where it's missing, so opening a database that has them locks no table.
  `do $do$
  declare
    entry record;
  begin
    -- Two processes opening the database at once would both make the changes.
    if not exists (select from pg_roles where rolname = 'workbot_app') then
      create role workbot_app;
    end if;
    -- The role that creates another can't switch to it until it's granted.
    if not pg_has_role(current_user, 'workbot_app', 'set') then
      grant workbot_app to current_user with inherit false, set true;
    end if;
    if not has_schema_privilege('workbot_app', 'public', 'usage') then
      grant usage on schema public to workbot_app;
    end if;
    for entry in
      select oid, oid::regclass as name, relrowsecurity and relforcerowsecurity as forced
      from pg_class
      where relnamespace = 'public'::regnamespace and relkind = 'r'
    loop
      if not exists (
        select from pg_attribute
        where attrelid = entry.oid and attname = 'tenant'
      ) then
        -- The rows already there are this customer's.
        execute format('alter table %s add column tenant text not null
          default ${connectionTenant}', entry.name);
      end if;
      if not exists (select from pg_policy where polrelid = entry.oid) then
        execute format('create policy tenant on %s
          using (tenant = (select ${connectionTenant}))', entry.name);
      end if;
      if not entry.forced then
        execute format('alter table %s enable row level security,
          force row level security', entry.name);
      end if;
      if not (
        select bool_and(has_table_privilege('workbot_app', entry.oid, privilege))
        from unnest(array['select', 'insert', 'update', 'delete']) as privilege
      ) then
        execute format('grant select, insert, update, delete on %s to workbot_app',
          entry.name);
      end if;
    end loop;
    for entry in
      select * from (values
        ${naturalKeys.map((key) => `(${oneOf(key)})`).join(",\n        ")}
      ) as keys (name, on_table, kind, columns)
      where not exists (
        select from pg_index join pg_attribute
          on attrelid = indrelid and attnum = any (indkey)
        where indexrelid = keys.name::regclass and attname = 'tenant'
      )
    loop
      if entry.kind = 'index' then
        execute format('drop index %I', entry.name);
        execute format('create unique index %I on %I (tenant, %s)',
          entry.name, entry.on_table, entry.columns);
      else
        execute format('alter table %I drop constraint %I,
          add constraint %I %s (tenant, %s)', entry.on_table, entry.name,
          entry.name, entry.kind, entry.columns);
      end if;
    end loop;
  end
  $do$`,
  // A request's team is one of its customer's. Each customer has a check of its
  // own, for its rows only, which is replaced when it lacks a team the
  // customer's file has. Don't remove or rename a team that still has requests:
  // they no longer fit the request schema, so pages fail to read them, and the
  // next check that's added refuses them, so the database doesn't open.
  `do $$
  begin
    if not exists (
      select from pg_constraint
      where conrelid = 'requests'::regclass
        and conname = '${teamCheck}'::name
        and split_part(pg_get_constraintdef(oid), '(team = ', 2) like all (array[${teams.map((id) => `'%''${id}''%'`).join(", ")}])
    ) then
      alter table requests
        drop constraint if exists requests_team_check,
        drop constraint if exists "${teamCheck}",
        add constraint "${teamCheck}"
          check (tenant <> '${config.customer}' or team in (${oneOf(teams)}));
    end if;
  end
  $$`,
  // Moves the tickets out of `tickets`, which only fits GitHub. That table
  // stays, empty. A newer version replaces the one here, with no original, so
  // the next pull reads it again.
  `insert into shared_tickets
    (tenant, id, source, title, body, state, assignee, labels, link, updated_at)
    select tenant, 'github#' || number, 'github', title, body, state, assignee,
      labels, link, updated_at
    from tickets
    on conflict (tenant, id) do update set
      title = excluded.title, body = excluded.body, state = excluded.state,
      assignee = excluded.assignee, labels = excluded.labels,
      updated_at = excluded.updated_at, original = null
    where shared_tickets.link = excluded.link
      and shared_tickets.updated_at < excluded.updated_at`,
  `delete from tickets using shared_tickets
    where shared_tickets.tenant = tickets.tenant
      and shared_tickets.link = tickets.link`,
  // Keeps each request's ticket in step, whichever code changes the request.
  // To change the function, change what the first condition looks for too.
  `do $do$
  begin
    if not exists (
      select from pg_proc
      where oid = to_regprocedure('save_request_ticket()')
        and prosrc like '%new.tenant%'
    ) then
      create or replace function save_request_ticket() returns trigger
      language plpgsql as $function$
      begin
        if tg_op = 'DELETE' then
          delete from shared_tickets
          where tenant = old.tenant and id = 'workbot#' || old.id;
          return null;
        end if;
        insert into shared_tickets
          (tenant, id, source, title, body, state, team, link, updated_at, original)
        values (
          new.tenant, 'workbot#' || new.id, 'workbot', new.title, new.details,
          case new.status when 'done' then 'closed' else 'open' end,
          new.team, '/requests/' || new.id, new.created_at,
          to_jsonb(new) - 'tenant'
        )
        on conflict (tenant, id) do update set
          title = excluded.title, body = excluded.body, state = excluded.state,
          team = excluded.team, original = excluded.original,
          updated_at = clock_timestamp()
        where shared_tickets.original is distinct from excluded.original;
        return null;
      end
      $function$;
    end if;
    if not exists (
      select from pg_trigger
      where tgrelid = 'requests'::regclass and tgname = 'requests_shared_ticket'
    ) then
      create trigger requests_shared_ticket
        after insert or update or delete on requests
        for each row execute function save_request_ticket();
      -- Changes nothing, so the trigger copies the requests already there.
      update requests set title = title;
    end if;
  end
  $do$`,
];
