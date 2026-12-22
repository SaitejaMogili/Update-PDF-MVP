/**
 * Builds an in-memory Postgres (PGlite) that imitates the parts of Supabase
 * the migrations rely on, then applies supabase/migrations/*.sql in order.
 *
 * Fidelity notes (what matches real Supabase):
 *  - roles anon / authenticated (NOLOGIN) and service_role (BYPASSRLS)
 *  - Supabase's default privileges: ALL on new public tables/sequences and
 *    EXECUTE on new functions for anon, authenticated, service_role
 *  - auth.uid() / auth.role() use Supabase's real definitions (they read the
 *    PostgREST request.jwt.claims setting)
 *  - storage.buckets / storage.objects / storage.foldername() stubs
 * Not covered: PostgREST itself, GoTrue, real network auth. No secrets used.
 */
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite/vector";
import { uuid_ossp } from "@electric-sql/pglite/contrib/uuid_ossp";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const MIGRATIONS_DIR = fileURLToPath(new URL("../../../supabase/migrations/", import.meta.url));

const SHIM = `
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
grant usage on schema public to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;

create schema auth;
grant usage on schema auth to anon, authenticated, service_role;
create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}');
create function auth.uid() returns uuid language sql stable as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.sub', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
  )::uuid
$$;
create function auth.role() returns text language sql stable as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.role', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role')
  )::text
$$;
grant execute on all functions in schema auth to anon, authenticated, service_role;

create schema storage;
grant usage on schema storage to anon, authenticated, service_role;
create table storage.buckets (id text primary key, name text, public bool, file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects (id uuid default gen_random_uuid(), bucket_id text, name text, created_at timestamptz default now());
alter table storage.objects enable row level security;
create function storage.foldername(name text) returns text[] language sql as $$ select string_to_array(name, '/') $$;
`;

export function migrationFiles(): string[] {
  return readdirSync(MIGRATIONS_DIR).filter((f) => /^\d{4}_.+\.sql$/.test(f)).sort();
}

/** Create a database with the shim and migrations applied up to (and including) `upTo`, or all. */
export async function createTestDb(opts: { upTo?: string; before?: string } = {}) {
  const db = new PGlite({ extensions: { vector, uuid_ossp } });
  await db.exec(SHIM);
  for (const f of migrationFiles()) {
    if (opts.before && f >= opts.before) break;
    await db.exec(readFileSync(MIGRATIONS_DIR + f, "utf8"));
    if (opts.upTo && f.startsWith(opts.upTo)) break;
  }
  return db;
}

export async function applyMigration(db: PGlite, prefix: string) {
  const f = migrationFiles().find((x) => x.startsWith(prefix));
  if (!f) throw new Error(`migration ${prefix} not found`);
  await db.exec(readFileSync(MIGRATIONS_DIR + f, "utf8"));
}

/** Act as a signed-in user, the way PostgREST does (role + request.jwt.claims). */
export const asUser = (uid: string) =>
  `set role authenticated; select set_config('request.jwt.claims', '{"sub":"${uid}","role":"authenticated"}', false);`;
export const asAnon = `set role anon; select set_config('request.jwt.claims', '{"role":"anon"}', false);`;
export const asService = `set role service_role; select set_config('request.jwt.claims', '{"role":"service_role"}', false);`;

/** Run SQL as a role, always resetting afterwards. Resolves true if allowed, false if Postgres refused. */
export async function tryAs(db: PGlite, roleSql: string, sql: string): Promise<{ allowed: boolean; error?: string }> {
  try {
    await db.exec(roleSql + sql);
    return { allowed: true };
  } catch (e) {
    return { allowed: false, error: (e as Error).message };
  } finally {
    await db.exec(`reset role; select set_config('request.jwt.claims', '', false);`);
  }
}

export const USER_A = "11111111-1111-1111-1111-111111111111";
export const USER_B = "22222222-2222-2222-2222-222222222222";

export async function seedUsers(db: PGlite) {
  await db.exec(`insert into auth.users (id, email) values ('${USER_A}', 'a@test.local'), ('${USER_B}', 'b@test.local');`);
}

export async function profile(db: PGlite, id: string) {
  const r = await db.query<{ credits_balance: number; plan: string }>(
    `select credits_balance, plan from public.profiles where id = $1`, [id]);
  return r.rows[0];
}
