import { priorities, statuses, teams } from "./requests/options.ts";

// The database schema, run in order every time the database opens. Each
// statement must be idempotent: safe to run again on a database that already
// has it. To change a table later, add a new statement (such as
// `alter table ... add column if not exists ...`) instead of editing one here.

const oneOf = (values: readonly string[]) =>
  values.map((value) => `'${value}'`).join(", ");

export const schema: readonly string[] = [
  `create table if not exists requests (
    id uuid primary key default gen_random_uuid(),
    title text not null check (char_length(title) between 1 and 120),
    details text not null check (char_length(details) between 1 and 2000),
    team text not null check (team in (${oneOf(teams)})),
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
];
