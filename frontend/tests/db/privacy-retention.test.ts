/**
 * Migration 0016 — chat retention (BUG-047) and account deletion (BUG-046).
 * Isolated PGlite with Supabase-style stubs; synthetic rows only.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { PGlite } from "@electric-sql/pglite";
import { asAnon, asUser, createTestDb, seedUsers, tryAs, USER_A, USER_B } from "./supabase-shim";

const ROLLBACK = fileURLToPath(new URL("../../../supabase/rollbacks/0016_privacy_retention.down.sql", import.meta.url));
let db: PGlite;

const count = async (sql: string, params: unknown[] = []) => (await db.query<{ n: number }>(`select count(*)::int as n from ${sql}`, params)).rows[0].n;

async function deleteAccount(d: PGlite, user: string): Promise<string> {
  try { await d.query(`delete from auth.users where id = $1`, [user]); return "deleted"; }
  catch (e) { return (e as Error).message; }
}

async function chatWithFile(opts: { sessionExpired: boolean }) {
  const f = (await db.query<{ id: string }>(
    `insert into public.files (user_id, storage_path, filename, expires_at) values ($1, $2, 'chat.pdf', now() - interval '2 hours') returning id`,
    [USER_A, `${USER_A}/chat-${Math.random().toString(36).slice(2)}.pdf`])).rows[0].id;
  const s = (await db.query<{ id: string }>(
    `insert into public.chat_sessions (user_id, file_ids, expires_at) values ($1, $2, now() + ${opts.sessionExpired ? "interval '-1 minute'" : "interval '29 days'"}) returning id`,
    [USER_A, [f]])).rows[0].id;
  await db.query(`insert into public.chat_messages (session_id, role, content) values ($1, 'user', 'synthetic question'), ($1, 'assistant', 'synthetic answer quoting the document')`, [s]);
  await db.query(`insert into public.chat_embeddings (file_id, chunk_index, content) values ($1, 0, 'synthetic document text')`, [f]);
  return { fileId: f, sessionId: s };
}

beforeEach(async () => {
  db = await createTestDb();
  await seedUsers(db);
});

describe("account deletion (BUG-046)", () => {
  it("before 0016: fails for a user who has run a tool (the bug)", async () => {
    const old = await createTestDb({ before: "0016" });
    await seedUsers(old);
    await old.query(`insert into public.tool_jobs (user_id, tool_slug, status, credits_charged) values ($1, 'merge', 'done', 1)`, [USER_A]);
    expect(await deleteAccount(old, USER_A)).toMatch(/job owner and charge cannot change/);
  });

  it("after 0016: succeeds; personal data cascades, job history stays anonymised", async () => {
    await db.query(`insert into public.tool_jobs (user_id, tool_slug, status, credits_charged) values ($1, 'merge', 'done', 1)`, [USER_A]);
    await db.query(`insert into public.brain_agents (user_id, name, system_prompt) values ($1, 'Mine', 'synthetic')`, [USER_A]);
    await db.query(`insert into public.audit_logs (user_id, action) values ($1, 'synthetic')`, [USER_A]);
    await chatWithFile({ sessionExpired: false });
    expect(await deleteAccount(db, USER_A)).toBe("deleted");
    expect(await count(`public.profiles where id = $1`, [USER_A])).toBe(0);
    expect(await count(`public.files where user_id = $1`, [USER_A])).toBe(0);
    expect(await count(`public.chat_sessions`)).toBe(0);
    expect(await count(`public.chat_messages`)).toBe(0);
    expect(await count(`public.chat_embeddings`)).toBe(0);
    expect(await count(`public.brain_agents where user_id = $1`, [USER_A])).toBe(0);
    expect(await count(`public.tool_jobs where user_id is null and tool_slug = 'merge'`)).toBe(1);
    expect(await count(`public.audit_logs where user_id is null`)).toBe(1);
    expect(await count(`profiles where id = $1`, [USER_B])).toBe(1); // other users untouched
  });

  it("a job's owner still can't be changed to someone else", async () => {
    await db.query(`insert into public.tool_jobs (user_id, tool_slug, status, credits_charged) values ($1, 'merge', 'done', 1)`, [USER_A]);
    await expect(db.query(`update public.tool_jobs set user_id = $1`, [USER_B])).rejects.toThrow(/job owner and charge cannot change/);
  });
});

describe("chat retention (BUG-047)", () => {
  it("purges expired sessions with their messages; live sessions are kept", async () => {
    const expired = await chatWithFile({ sessionExpired: true });
    const live = await chatWithFile({ sessionExpired: false });
    const r = await db.query<{ n: number }>(`select public.purge_expired_chat_sessions(500) as n`);
    expect(r.rows[0].n).toBe(1);
    expect(await count(`public.chat_sessions where id = $1`, [expired.sessionId])).toBe(0);
    expect(await count(`public.chat_messages m join public.chat_sessions s on s.id = m.session_id`)).toBe(2);
    expect(await count(`public.chat_sessions where id = $1`, [live.sessionId])).toBe(1);
  });

  it("then the file cleanup removes the expired chat's file and search index; the live chat keeps its index", async () => {
    const expired = await chatWithFile({ sessionExpired: true });
    const live = await chatWithFile({ sessionExpired: false });
    await db.query(`select public.purge_expired_chat_sessions(500)`);
    const claimed = (await db.query<{ file_id: string; action: string }>(`select file_id, action from public.claim_file_cleanup(100, 900)`)).rows;
    expect(claimed).toContainEqual({ file_id: expired.fileId, action: "delete_row" });
    expect(claimed).toContainEqual({ file_id: live.fileId, action: "purge_object" });
    expect(await count(`public.chat_embeddings where file_id = $1`, [expired.fileId])).toBe(0);
    expect(await count(`public.chat_embeddings where file_id = $1`, [live.fileId])).toBe(1);
  });

  it("is idempotent and users can't call it", async () => {
    await chatWithFile({ sessionExpired: true });
    expect((await db.query<{ n: number }>(`select public.purge_expired_chat_sessions(500) as n`)).rows[0].n).toBe(1);
    expect((await db.query<{ n: number }>(`select public.purge_expired_chat_sessions(500) as n`)).rows[0].n).toBe(0);
    for (const role of [asUser(USER_A), asAnon]) {
      expect((await tryAs(db, role, `select public.purge_expired_chat_sessions(10)`)).allowed).toBe(false);
    }
  });
});

describe("rollback", () => {
  it("restores 0012 behaviour (account deletion blocked again) and re-applying works", async () => {
    await db.exec(readFileSync(ROLLBACK, "utf8"));
    await db.query(`insert into public.tool_jobs (user_id, tool_slug, status, credits_charged) values ($1, 'merge', 'done', 1)`, [USER_A]);
    expect(await deleteAccount(db, USER_A)).toMatch(/job owner/);
    await expect(db.query(`select public.purge_expired_chat_sessions(1)`)).rejects.toThrow();
    await db.exec(readFileSync(fileURLToPath(new URL("../../../supabase/migrations/0016_privacy_retention.sql", import.meta.url)), "utf8"));
    expect(await deleteAccount(db, USER_A)).toBe("deleted");
  });
});
