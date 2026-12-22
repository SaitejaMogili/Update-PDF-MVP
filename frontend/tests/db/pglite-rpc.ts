/**
 * Runs Supabase-style rpc(fn, args) against PGlite, as the service role, using the
 * REAL SQL functions from the migrations. Lets the app's own lifecycle code
 * (rpcLifecycle) be tested against the database logic. No secrets.
 */
import type { PGlite } from "@electric-sql/pglite";
import type { RpcClientLike } from "@/lib/jobs/lifecycle";

export function pgliteRpc(db: PGlite, role = "service_role"): RpcClientLike & { calls: string[]; failNext?: string } {
  const client = {
    calls: [] as string[],
    failNext: undefined as string | undefined,
    async rpc(fn: string, args: Record<string, unknown>) {
      client.calls.push(fn);
      if (client.failNext === fn) {
        client.failNext = undefined;
        return { data: null, error: { message: "simulated network failure" } };
      }
      const keys = Object.keys(args);
      const values = keys.map((k) => {
        const v = args[k];
        if (Array.isArray(v)) return `{${v.join(",")}}`;
        if (v && typeof v === "object") return JSON.stringify(v);
        return v ?? null;
      });
      const sql = `select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(", ")}) as r`;
      try {
        await db.exec(`set role ${role}`);
        const res = await db.query<{ r: unknown }>(sql, values);
        return { data: res.rows[0]?.r ?? null, error: null };
      } catch (e) {
        return { data: null, error: { message: (e as Error).message } };
      } finally {
        await db.exec("reset role");
      }
    },
  };
  return client;
}

/** Superuser helpers for test setup/inspection. */
export async function balance(db: PGlite, userId: string): Promise<number> {
  const r = await db.query<{ credits_balance: number }>(`select credits_balance from public.profiles where id = $1`, [userId]);
  return r.rows[0].credits_balance;
}

export async function ledger(db: PGlite, ref: string) {
  const r = await db.query<{ delta: number; reason: string }>(
    `select delta, reason from public.credit_ledger where reference_id = $1 order by created_at, delta`, [ref]);
  return r.rows;
}

export async function job(db: PGlite, id: string) {
  const r = await db.query<{ status: string; refunded_at: string | null; failure_code: string | null; error_message: string | null; output_file_id: string | null; expires_at: string | null; credits_charged: number }>(
    `select status, refunded_at, failure_code, error_message, output_file_id, expires_at, credits_charged from public.tool_jobs where id = $1`, [id]);
  return r.rows[0];
}

/** Pretend the server was killed long ago: move the job's deadline into the past. */
export async function expire(db: PGlite, id: string) {
  await db.query(`update public.tool_jobs set expires_at = now() - interval '1 second' where id = $1`, [id]);
}

export async function setBalance(db: PGlite, userId: string, n: number) {
  await db.query(`update public.profiles set credits_balance = $2 where id = $1`, [userId, n]);
}

export async function insertFile(db: PGlite, userId: string): Promise<string> {
  const r = await db.query<{ id: string }>(
    `insert into public.files (user_id, storage_path, filename, mime_type, size_bytes) values ($1, $2, 'x.pdf', 'application/pdf', 10) returning id`, [userId, `${userId}/x.pdf`]);
  return r.rows[0].id;
}
