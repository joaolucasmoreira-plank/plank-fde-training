-- The role the database MCP server (mcp/database.ts) logs in as: it can read
-- every table in the public schema except memories, memory_resets,
-- page_copies, roles, people, service_keys and github_tokens, and change nothing. Run it as the database's owner, on
-- the database the server will read:
--
--   psql -d workbot -f mcp/database-role.sql
--
-- then point MCP_DATABASE_URL at it, such as
-- postgres://workbot_readonly@localhost/workbot. On a server that needs
-- passwords, give it one with `\password workbot_readonly`.
--
-- It's safe to run again. It runs as one transaction, so the grant on every
-- table and the revokes below take effect together: those
-- tables are never readable, even halfway through.

begin;

do $$
begin
  if not exists (select from pg_roles where rolname = 'workbot_readonly') then
    create role workbot_readonly login;
  end if;
end
$$;

alter role workbot_readonly
  nosuperuser nocreatedb nocreaterole noreplication nobypassrls;

-- A second guard, if a grant below is ever widened by mistake.
alter role workbot_readonly set default_transaction_read_only = on;
alter role workbot_readonly set statement_timeout = '10s';

grant usage on schema public to workbot_readonly;
grant select on all tables in schema public to workbot_readonly;

-- Tables the app creates later, as the role running this file, are readable
-- too.
alter default privileges in schema public
  grant select on tables to workbot_readonly;

-- Except what people tell WorkBot about themselves, when they asked it to
-- forget, the web pages they had it read, who holds each role, who may sign in, the services' keys and people's GitHub tokens. The app
-- revokes these too when it creates the tables (src/lib/schema.ts), since the default above grants them.
do $$
begin
  if to_regclass('public.memories') is not null then
    revoke all on memories from workbot_readonly;
  end if;
  if to_regclass('public.memory_resets') is not null then
    revoke all on memory_resets from workbot_readonly;
  end if;
  if to_regclass('public.page_copies') is not null then
    revoke all on page_copies from workbot_readonly;
  end if;
  if to_regclass('public.roles') is not null then
    revoke all on roles from workbot_readonly;
  end if;
  if to_regclass('public.people') is not null then
    revoke all on people from workbot_readonly;
  end if;
  if to_regclass('public.service_keys') is not null then
    revoke all on service_keys from workbot_readonly;
  end if;
  if to_regclass('public.github_tokens') is not null then
    revoke all on github_tokens from workbot_readonly;
  end if;
end
$$;

commit;
