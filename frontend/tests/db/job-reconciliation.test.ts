/**
 * REAL SQL tests for migration 0012 (BUG-039 / BUG-035): job state machine and
 * credit reconciliation. Every migration is applied to an in-memory Supabase-like
 * Postgres (PGlite) — isolated, nothing touches the live database. No secrets.
 *
 * The app's own lifecycle code (rpcLifecycle) and job runner are exercised against
 * these SQL functions through pgliteRpc.
 *
 * Note: PGlite is a single connection, so "concurrent" calls here run interleaved,
 * not truly in parallel. Correctness under real parallelism comes from the row lock
 * in fail_tool_job, the guarded UPDATE in complete_tool_job, SKIP LOCKED in the
 * reconciler and the unique ledger indexes — the last two are tested directly.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createTestDb, seedUsers, tryAs, asUser, asAnon, asService, USER_A, USER_B } from "./supabase-shim";
import { balance, expire, insertFile, job, ledger, pgliteRpc, setBalance } from "./pglite-rpc";
import { rpcLifecycle, type JobLifecycle } from "@/lib/jobs/lifecycle";
import { reconcileAll, reconcileIfExpired } from "@/lib/jobs/reconcile";
import { runFileTool } from "@/lib/jobs/run-file-tool";
import { PdfCoError } from "@/lib/pdf-co";
import { fakeService } from "../pdf-tools/fake-service";

let db: PGlite;
let lc: JobLifecycle;

const start = (cost = 5, ttlSeconds = 360, userId = USER_A) =>
  lc.start({ userId, tool: "compress", cost, inputFileIds: [], params: { level: "medium" }, ttlSeconds });

async function startedJob(cost = 5): Promise<string> {
  const r = await start(cost);
  if (!r.ok) throw new Error(`start failed: ${r.error}`);
  return r.jobId;
}

beforeAll(async () => {
  db = await createTestDb();
  await seedUsers(db);
  lc = rpcLifecycle(pgliteRpc(db));
});

describe("migration compatibility (0009 → 0012)", () => {
  it("applies on top of 0009, 0010 and 0011 and adds the lifecycle columns", async () => {
    const cols = (await db.query<{ column_name: string }>(
      `select column_name from information_schema.columns where table_schema='public' and table_name='tool_jobs'`)).rows.map((r) => r.column_name);
    expect(cols).toEqual(expect.arrayContaining(["heartbeat_at", "expires_at", "refunded_at", "failure_code", "updated_at"]));
  });

  it("0009 protections still hold: users can't move credits or write the ledger", async () => {
    expect((await tryAs(db, asUser(USER_A), `select public.refund_credits('${USER_A}', 5000, 'hack');`)).allowed).toBe(false);
    expect((await tryAs(db, asUser(USER_A), `update public.profiles set credits_balance = 999999 where id = '${USER_A}';`)).allowed).toBe(false);
    expect((await tryAs(db, asUser(USER_A), `insert into public.credit_ledger (user_id, delta, reason, balance_after) values ('${USER_A}', 1, 'x', 1);`)).allowed).toBe(false);
    expect((await tryAs(db, asService, `select public.debit_credits('${USER_B}', 1, 'merge');`)).allowed).toBe(true);
  });

  it("0010 billing table and 0011 storage bucket are untouched", async () => {
    const t = await db.query(`select 1 from information_schema.tables where table_schema='public' and table_name='billing_events'`);
    expect(t.rows).toHaveLength(1);
    const b = await db.query<{ allowed_mime_types: string[] }>(`select allowed_mime_types from storage.buckets where id='uploads'`);
    expect(b.rows[0].allowed_mime_types).toEqual(expect.arrayContaining(["application/pdf", "image/png"]));
  });

  it("legacy jobs (no expires_at) are never touched by reconciliation", async () => {
    const r = await db.query<{ id: string }>(
      `insert into public.tool_jobs (user_id, tool_slug, status, credits_charged, started_at) values ($1, 'merge', 'processing', 1, now() - interval '2 days') returning id`, [USER_A]);
    await lc.reconcile();
    expect((await job(db, r.rows[0].id)).status).toBe("processing");
  });
});

describe("permissions", () => {
  it.each([
    ["start_tool_job", `select public.start_tool_job('${USER_A}', 'compress', 1);`],
    ["fail_tool_job", `select public.fail_tool_job(gen_random_uuid(), 'x');`],
    ["complete_tool_job", `select public.complete_tool_job(gen_random_uuid(), gen_random_uuid());`],
    ["reconcile_expired_tool_jobs", `select public.reconcile_expired_tool_jobs();`],
    ["heartbeat_tool_job", `select public.heartbeat_tool_job(gen_random_uuid());`],
  ])("users and anon can't call %s", async (_n, sql) => {
    expect((await tryAs(db, asUser(USER_A), sql)).allowed).toBe(false);
    expect((await tryAs(db, asAnon, sql)).allowed).toBe(false);
  });

  it("users can't create or change job rows directly (no fake 'done' jobs, no refunded_at games)", async () => {
    const id = await startedJob(1);
    expect((await tryAs(db, asUser(USER_A), `insert into public.tool_jobs (user_id, tool_slug, status) values ('${USER_A}', 'x', 'done');`)).allowed).toBe(false);
    expect((await tryAs(db, asUser(USER_A), `update public.tool_jobs set status = 'failed' where id = '${id}';`)).allowed).toBe(false);
  });

  it("users can still read their own jobs, not other users'", async () => {
    const id = await startedJob(1);
    await db.exec(asUser(USER_A));
    const own = await db.query(`select id from public.tool_jobs where id = $1`, [id]);
    await db.exec(`reset role; select set_config('request.jwt.claims', '', false);`);
    await db.exec(asUser(USER_B));
    const other = await db.query(`select id from public.tool_jobs where id = $1`, [id]);
    await db.exec(`reset role; select set_config('request.jwt.claims', '', false);`);
    expect(own.rows).toHaveLength(1);
    expect(other.rows).toHaveLength(0);
  });
});

describe("start_tool_job — job and charge are one transaction", () => {
  it("creates the job and charges once, with the ledger row pointing at the job", async () => {
    await setBalance(db, USER_A, 100);
    const id = await startedJob(5);
    expect(await balance(db, USER_A)).toBe(95);
    expect(await ledger(db, id)).toEqual([{ delta: -5, reason: "job_charge:compress" }]);
    const j = await job(db, id);
    expect(j).toMatchObject({ status: "processing", credits_charged: 5, refunded_at: null });
    expect(Date.parse(j.expires_at!) - Date.now()).toBeGreaterThan(350_000);
  });

  it("insufficient credits → no job, no charge", async () => {
    await setBalance(db, USER_A, 2);
    const before = (await db.query(`select count(*)::int as n from public.tool_jobs`)).rows[0];
    const r = await start(5);
    expect(r).toEqual({ ok: false, error: "insufficient_credits" });
    expect(await balance(db, USER_A)).toBe(2);
    expect((await db.query(`select count(*)::int as n from public.tool_jobs`)).rows[0]).toEqual(before);
  });

  it.each([
    ["zero cost", { cost: 0 }, "invalid_amount"],
    ["bad tool name", { tool: "Robert'); drop table--" }, "invalid_tool"],
    ["TTL too short", { ttlSeconds: 1 }, "invalid_ttl"],
  ])("rejects %s without charging", async (_n, over, error) => {
    await setBalance(db, USER_A, 50);
    const r = await lc.start({ userId: USER_A, tool: "compress", cost: 1, inputFileIds: [], params: null, ttlSeconds: 360, ...over });
    expect(r).toEqual({ ok: false, error });
    expect(await balance(db, USER_A)).toBe(50);
  });

  it("database transaction failure while creating the job rolls back the charge", async () => {
    await setBalance(db, USER_A, 50);
    await db.exec(`create function public.t_break() returns trigger language plpgsql as $$ begin raise exception 'disk full'; end $$;
                   create trigger t_break before insert on public.tool_jobs for each row execute function public.t_break();`);
    try {
      const r = await start(5);
      expect(r).toEqual({ ok: false, error: "db_error" });
      expect(await balance(db, USER_A)).toBe(50);
    } finally {
      await db.exec(`drop trigger t_break on public.tool_jobs; drop function public.t_break();`);
    }
  });

  it("a second charge for the same job is impossible (unique index)", async () => {
    await setBalance(db, USER_A, 50);
    const id = await startedJob(1);
    await expect(db.query(`select public.debit_credits($1, 1, 'job_charge:compress', $2)`, [USER_A, id])).rejects.toThrow(/duplicate key|unique/i);
    expect(await balance(db, USER_A)).toBe(49);
  });
});

describe("complete / fail — exactly-once outcomes", () => {
  it("successful processing: done, output linked, no refund", async () => {
    await setBalance(db, USER_A, 20);
    const id = await startedJob(5);
    const file = await insertFile(db, USER_A);
    expect(await lc.complete(id, file)).toEqual({ ok: true });
    expect(await job(db, id)).toMatchObject({ status: "done", output_file_id: file, refunded_at: null });
    expect(await balance(db, USER_A)).toBe(15);
    expect(await lc.complete(id, file)).toMatchObject({ ok: false, error: "not_processing" });
  });

  it("can't attach another user's file as the output", async () => {
    const id = await startedJob(1);
    const foreign = await insertFile(db, USER_B);
    expect(await lc.complete(id, foreign)).toMatchObject({ ok: false, error: "invalid_output" });
  });

  it("failed processing: refunded once; repeating fail is a no-op", async () => {
    await setBalance(db, USER_A, 20);
    const id = await startedJob(5);
    expect(await lc.fail(id, "pdfco_timeout", "Processing took too long.")).toEqual({ ok: true, refunded: true, status: "failed" });
    expect(await lc.fail(id, "pdfco_timeout", "again")).toEqual({ ok: true, refunded: false, status: "failed" });
    expect(await balance(db, USER_A)).toBe(20);
    expect(await ledger(db, id)).toEqual([{ delta: -5, reason: "job_charge:compress" }, { delta: 5, reason: "job_refund:compress" }]);
    expect(await job(db, id)).toMatchObject({ status: "failed", failure_code: "pdfco_timeout", error_message: "Processing took too long." });
  });

  it("a second refund for the same job is impossible even bypassing fail_tool_job (unique index)", async () => {
    const id = await startedJob(1);
    await lc.fail(id, "x", "x");
    await expect(db.query(`select public.refund_credits($1, 1, 'job_refund:compress', $2)`, [USER_A, id])).rejects.toThrow(/duplicate key|unique/i);
  });

  it("refund after success is refused; success after refund is refused", async () => {
    await setBalance(db, USER_A, 20);
    const a = await startedJob(5);
    await lc.complete(a, await insertFile(db, USER_A));
    expect(await lc.fail(a, "x", "x")).toEqual({ ok: true, refunded: false, status: "done" });

    const b = await startedJob(5);
    await lc.fail(b, "x", "x");
    expect(await lc.complete(b, await insertFile(db, USER_A))).toMatchObject({ ok: false, error: "not_processing", status: "failed" });
    expect(await balance(db, USER_A)).toBe(15);
  });

  it.each([1, 2, 3, 4, 5])("concurrent completion and refund attempts (run %i): exactly one wins, money consistent", async () => {
    await setBalance(db, USER_A, 20);
    const id = await startedJob(5);
    const file = await insertFile(db, USER_A);
    const [c, f, r] = await Promise.all([lc.complete(id, file), lc.fail(id, "x", "x"), (async () => { await expire(db, id); return lc.reconcile({ jobId: id }); })()]);
    const j = await job(db, id);
    const refunds = (await ledger(db, id)).filter((l) => l.delta > 0).length;
    if (j.status === "done") {
      expect(c.ok).toBe(true);
      expect(refunds).toBe(0);
      expect(await balance(db, USER_A)).toBe(15);
    } else {
      expect(j.status).toBe("failed");
      expect(refunds).toBe(1);
      expect(await balance(db, USER_A)).toBe(20);
    }
    expect(f.ok && r.ok).toBe(true);
  });

  it("state machine: final states can't change, money fields can't change, refunded_at can't be cleared", async () => {
    const id = await startedJob(1);
    await lc.fail(id, "x", "x");
    await expect(db.query(`update public.tool_jobs set status = 'processing' where id = $1`, [id])).rejects.toThrow(/invalid tool job transition/);
    await expect(db.query(`update public.tool_jobs set refunded_at = null where id = $1`, [id])).rejects.toThrow(/refunded_at/);
    await expect(db.query(`update public.tool_jobs set credits_charged = 999 where id = $1`, [id])).rejects.toThrow(/charge cannot change/);
    await expect(db.query(`insert into public.tool_jobs (user_id, tool_slug, status) values ($1, 'x', 'bogus')`, [USER_A])).rejects.toThrow(/check/);
  });

  it("refund database failure rolls back the whole fail (job not marked failed without its refund); later reconcile refunds once", async () => {
    await setBalance(db, USER_A, 20);
    const id = await startedJob(5);
    await db.exec(`create function public.t_ledger_break() returns trigger language plpgsql as $$ begin raise exception 'ledger down'; end $$;
                   create trigger t_ledger_break before insert on public.credit_ledger for each row execute function public.t_ledger_break();`);
    try {
      expect(await lc.fail(id, "x", "x")).toEqual({ ok: false, error: "db_error" });
      expect((await job(db, id)).status).toBe("processing");
      expect(await balance(db, USER_A)).toBe(15);
    } finally {
      await db.exec(`drop trigger t_ledger_break on public.credit_ledger; drop function public.t_ledger_break();`);
    }
    await expire(db, id);
    expect((await lc.reconcile({ jobId: id }))).toMatchObject({ ok: true, refunded: 1 });
    expect(await balance(db, USER_A)).toBe(20);
  });
});

describe("expiry and reconciliation", () => {
  it("server terminated after charging: the job expires and reconciliation refunds it once", async () => {
    await setBalance(db, USER_A, 20);
    const id = await startedJob(5); // ...and the request is killed here: no complete, no fail
    expect(await balance(db, USER_A)).toBe(15);
    expect((await lc.reconcile({ jobId: id }))).toMatchObject({ refunded: 0 }); // not expired yet → untouched
    await expire(db, id);
    expect(await lc.reconcile({ jobId: id })).toMatchObject({ ok: true, refunded: 1, jobIds: [id] });
    expect(await balance(db, USER_A)).toBe(20);
    expect(await job(db, id)).toMatchObject({ status: "failed", failure_code: "expired" });
  });

  it("duplicate reconciliation requests refund once", async () => {
    await setBalance(db, USER_A, 20);
    const id = await startedJob(5);
    await expire(db, id);
    const results = await Promise.all([1, 2, 3, 4, 5].map(() => lc.reconcile({ jobId: id })));
    expect(results.reduce((n, r) => n + (r.ok ? r.refunded : 0), 0)).toBe(1);
    expect(await balance(db, USER_A)).toBe(20);
    expect((await ledger(db, id)).filter((l) => l.delta > 0)).toHaveLength(1);
  });

  it("legitimate long-running jobs are not refunded early", async () => {
    await setBalance(db, USER_A, 20);
    const id = await startedJob(5);
    await db.query(`update public.tool_jobs set started_at = now() - interval '299 seconds' where id = $1`, [id]);
    await lc.reconcile();
    expect((await job(db, id)).status).toBe("processing");
    expect(await balance(db, USER_A)).toBe(15);
  });

  it("late API response after expiry can't deliver; it is refunded instead", async () => {
    await setBalance(db, USER_A, 20);
    const id = await startedJob(5);
    await expire(db, id);
    expect(await lc.complete(id, await insertFile(db, USER_A))).toMatchObject({ ok: false, error: "expired" });
    expect((await job(db, id)).status).toBe("processing");
    expect(await lc.fail(id, "expired", "x")).toMatchObject({ refunded: true });
    expect(await balance(db, USER_A)).toBe(20);
  });

  it("heartbeat extends the deadline but never past the hard cap", async () => {
    const id = await startedJob(1);
    const r = await db.query<{ r: { ok: boolean; expires_at: string } }>(`select public.heartbeat_tool_job($1, 10000, 600) as r`, [id]);
    const exp = Date.parse(r.rows[0].r.expires_at);
    expect(exp - Date.now()).toBeLessThanOrEqual(600_000 + 2000);
    expect(exp - Date.now()).toBeGreaterThan(500_000);
    await lc.fail(id, "x", "x");
    const after = await db.query<{ r: { ok: boolean } }>(`select public.heartbeat_tool_job($1, 60) as r`, [id]);
    expect(after.rows[0].r.ok).toBe(false);
  });

  it("scheduler failure and recovery: a backlog from days of missed runs is cleared in batches, each refunded once", async () => {
    await setBalance(db, USER_B, 1000);
    const ids: string[] = [];
    for (let i = 0; i < 25; i++) {
      const r = await lc.start({ userId: USER_B, tool: "edit", cost: 2, inputFileIds: [], params: null, ttlSeconds: 360 });
      if (r.ok) ids.push(r.jobId);
    }
    await db.query(`update public.tool_jobs set expires_at = now() - interval '3 days' where id = any($1::uuid[])`, [`{${ids.join(",")}}`]);
    expect(await balance(db, USER_B)).toBe(950);

    const failingOnce = pgliteRpc(db);
    failingOnce.failNext = "reconcile_expired_tool_jobs";
    expect(await reconcileAll(rpcLifecycle(failingOnce), { batchSize: 10 })).toMatchObject({ ok: false, refunded: 0 }); // scheduler run fails

    const summary = await reconcileAll(lc, { batchSize: 10 }); // next run recovers everything
    expect(summary).toMatchObject({ ok: true, refunded: 25, more: false });
    expect(summary.batches).toBe(3);
    expect(await balance(db, USER_B)).toBe(1000);
    expect(await reconcileAll(lc, { batchSize: 10 })).toMatchObject({ refunded: 0 });
  });

  it("reconcile-on-read: polling an expired job refunds it and reports failed", async () => {
    await setBalance(db, USER_A, 20);
    const id = await startedJob(5);
    await expire(db, id);
    const row = await job(db, id);
    const shown = await reconcileIfExpired({ id, status: row.status, expires_at: row.expires_at }, lc);
    expect(shown.status).toBe("failed");
    expect(shown.error).toMatch(/refunded/);
    expect(await balance(db, USER_A)).toBe(20);
  });
});

describe("job runner against the real SQL", () => {
  const output = { bytes: new TextEncoder().encode("%PDF-1.7 synthetic"), filename: "a-compressed.pdf", mimeType: "application/pdf", extension: "pdf" };
  const svc = () => fakeService({ onFileInsert: async () => insertFile(db, USER_A) }).service;

  it("success: charged once, done", async () => {
    await setBalance(db, USER_A, 10);
    const res = await runFileTool({ service: svc(), lifecycle: lc, userId: USER_A, tool: "compress", cost: 1, inputFileIds: [], failureMessage: "x", process: async () => output });
    expect(res.status).toBe(202);
    const { jobId } = await res.json();
    expect((await job(db, jobId)).status).toBe("done");
    expect(await balance(db, USER_A)).toBe(9);
  });

  it("failure: refunded once, job failed with the safe message", async () => {
    await setBalance(db, USER_A, 10);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await runFileTool({ service: svc(), lifecycle: lc, userId: USER_A, tool: "compress", cost: 1, inputFileIds: [], failureMessage: "x",
      process: async () => { throw new PdfCoError("password_protected"); } });
    expect(res.status).toBe(400);
    const { jobId } = await res.json();
    expect(await job(db, jobId)).toMatchObject({ status: "failed", failure_code: "pdfco_password_protected" });
    expect(await balance(db, USER_A)).toBe(10);
    vi.restoreAllMocks();
  });

  it("insufficient credits: 402, nothing charged, tool never runs", async () => {
    await setBalance(db, USER_A, 0);
    const process = vi.fn();
    const res = await runFileTool({ service: svc(), lifecycle: lc, userId: USER_A, tool: "compress", cost: 1, inputFileIds: [], failureMessage: "x", process });
    expect(res.status).toBe(402);
    expect(process).not.toHaveBeenCalled();
    expect(await balance(db, USER_A)).toBe(0);
  });

  it("late API response: the reconciler refunded the job mid-processing → 409, no output, one refund", async () => {
    await setBalance(db, USER_A, 10);
    vi.spyOn(console, "error").mockImplementation(() => {});
    let jobId = "";
    const res = await runFileTool({ service: svc(), lifecycle: lc, userId: USER_A, tool: "compress", cost: 1, inputFileIds: [], failureMessage: "x",
      process: async (id) => { jobId = id; await expire(db, id); await lc.reconcile({ jobId: id }); return output; } });
    expect(res.status).toBe(409);
    expect((await job(db, jobId)).status).toBe("failed");
    expect(await balance(db, USER_A)).toBe(10);
    expect((await ledger(db, jobId)).filter((l) => l.delta > 0)).toHaveLength(1);
    vi.restoreAllMocks();
  });
});
