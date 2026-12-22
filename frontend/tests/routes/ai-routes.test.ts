/**
 * BUG-041 batch 1 — AI routes on the durable job lifecycle.
 * Real job/credit SQL (PGlite); OpenAI and the AI tool functions are MOCKED. No paid calls.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import OpenAI from "openai";
import { balance, expire, setBalance } from "../db/pglite-rpc";
import { createHarness, lastJob, post, readSse, refundsFor, seedPdf, USER_A, FILE_ID, type Harness } from "./harness";

const state = vi.hoisted(() => ({
  user: null as null | { id: string },
  service: null as unknown,
  summarize: undefined as unknown as (b: ArrayBuffer) => Promise<unknown>,
  stream: undefined as unknown as (signal?: AbortSignal) => AsyncIterable<{ choices: Array<{ delta: { content?: string } }> }>,
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user: state.user } }) } }),
}));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: () => state.service }));
vi.mock("@/lib/tools/summarize", () => ({ summarizePdf: (b: ArrayBuffer) => state.summarize(b) }));
vi.mock("@/lib/tools/health-score", () => ({ healthScorePdf: (b: ArrayBuffer) => state.summarize(b) }));
vi.mock("@/lib/tools/translate", async () => ({
  ...(await vi.importActual<object>("@/lib/tools/translate-shared")),
  translatePdf: async () => { await state.summarize(new ArrayBuffer(0)); return new TextEncoder().encode("%PDF-1.7 translated"); },
}));
vi.mock("@/lib/tools/voice-to-doc", async () => ({
  ...(await vi.importActual<object>("@/lib/tools/voice-to-doc-shared")),
  generateVoiceDoc: async () => { await state.summarize(new ArrayBuffer(0)); return new TextEncoder().encode("%PDF-1.7 voice"); },
}));
vi.mock("@/lib/tools/chat", () => ({ embedQuery: async () => [0.1], searchChunks: async () => [{ pageNumber: 1, content: "synthetic excerpt" }] }));
vi.mock("@/lib/brain", () => ({ embedQuery: async () => [0.1], searchBrain: async () => [{ filename: "a.pdf", pageNumber: 2, content: "synthetic" }] }));
vi.mock("@/lib/openai", () => ({
  openai: { chat: { completions: { create: async (_b: unknown, o?: { signal?: AbortSignal }) => state.stream(o?.signal) } } },
}));

let h: Harness;
const tokens = (...t: string[]) => async function* () { for (const x of t) yield { choices: [{ delta: { content: x } }] }; };
const rateLimit = () => new OpenAI.RateLimitError(429, undefined, "Rate limit reached for synthetic-secret-prompt", new Headers());

beforeAll(async () => { h = await createHarness(); });
beforeEach(async () => {
  state.user = { id: USER_A };
  state.service = h.service;
  state.summarize = async () => ({ summary: "synthetic summary", keyPoints: [] });
  state.stream = () => tokens("Hello", " world")();
  h.tables.files = [];
  seedPdf(h);
  await setBalance(h.db, USER_A, 100);
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

// ── Non-streaming AI routes ───────────────────────────────────────────────
const NON_STREAMING = [
  { name: "summarize", tool: "summarize", cost: 3, load: () => import("@/app/api/tools/summarize/route"), body: { fileId: FILE_ID } },
  { name: "health-score", tool: "health-score", cost: 5, load: () => import("@/app/api/tools/health-score/route"), body: { fileId: FILE_ID } },
  { name: "translate", tool: "translate", cost: 5, load: () => import("@/app/api/tools/translate/route"), body: { fileId: FILE_ID, targetLang: "es" } },
] as const;

describe.each(NON_STREAMING)("$name", ({ tool, cost, load, body }) => {
  it("success: charged once, job done, same response shape", async () => {
    const { POST } = await load();
    const res = await POST(post(body));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toMatchObject({ status: "done", jobId: expect.any(String) });
    if (tool === "translate") expect(json).toMatchObject({ downloadUrl: expect.stringContaining("https://"), filename: "Report-spanish.pdf" });
    else expect(json.result).toBeDefined();
    expect(await balance(h.db, USER_A)).toBe(100 - cost);
    expect(await lastJob(h, tool)).toMatchObject({ status: "done", credits_charged: cost, refunded_at: null });
  });

  it("provider rate limit → 429 'not charged', refunded once, provider text never logged", async () => {
    state.summarize = async () => { throw rateLimit(); };
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { POST } = await load();
    const res = await POST(post(body));
    expect(res.status).toBe(429);
    expect((await res.json()).error).toMatch(/not been charged/);
    const job = await lastJob(h, tool);
    expect(job).toMatchObject({ status: "failed", failure_code: "ai_rate_limited" });
    expect(await refundsFor(h, job.id)).toBe(1);
    expect(await balance(h.db, USER_A)).toBe(100);
    expect(JSON.stringify(log.mock.calls)).not.toContain("synthetic-secret-prompt");
  });

  it("provider timeout → 504, refunded", async () => {
    state.summarize = async () => { throw new OpenAI.APIConnectionTimeoutError(); };
    const { POST } = await load();
    expect((await POST(post(body))).status).toBe(504);
    expect(await balance(h.db, USER_A)).toBe(100);
  });

  it("insufficient credits → 402, no job, AI never called", async () => {
    await setBalance(h.db, USER_A, cost - 1);
    const spy = vi.fn();
    state.summarize = spy;
    const before = await lastJob(h, tool);
    const { POST } = await load();
    expect((await POST(post(body))).status).toBe(402);
    expect(spy).not.toHaveBeenCalled();
    expect((await lastJob(h, tool))?.id).toBe(before?.id);
  });

  it("unauthorized → 401, nothing charged", async () => {
    state.user = null;
    const { POST } = await load();
    expect((await POST(post(body))).status).toBe(401);
    expect(await balance(h.db, USER_A)).toBe(100);
  });

  it("interrupted request: job expires and is reconciled; the late AI result is refused (409), one refund", async () => {
    let release!: () => void;
    state.summarize = () => new Promise((r) => { release = () => r({ summary: "late" }); });
    const { POST } = await load();
    const pending = POST(post(body));
    await vi.waitFor(async () => expect((await lastJob(h, tool))?.status).toBe("processing"));
    const job = await lastJob(h, tool);
    // The server "was killed": the deadline passes and the scheduler refunds the job…
    await expire(h.db, job.id);
    await h.db.query(`select public.reconcile_expired_tool_jobs()`);
    // …then the AI answer arrives late, concurrently with a second reconcile attempt.
    release();
    const [res] = await Promise.all([pending, h.db.query(`select public.reconcile_expired_tool_jobs()`)]);
    expect(res.status).toBe(409);
    expect(await refundsFor(h, job.id)).toBe(1);
    expect(await balance(h.db, USER_A)).toBe(100);
    expect((await lastJob(h, tool)).status).toBe("failed");
  });
});

describe("voice-to-doc", () => {
  const form = () => {
    const f = new FormData();
    f.set("audio", new File([new Uint8Array([1, 2, 3])], "memo.webm", { type: "audio/webm" }));
    f.set("docType", "meeting-notes");
    return new Request("http://x/api", { method: "POST", body: f });
  };
  it("success: charged 10, output now recorded in files (auto-deleted after 1 h)", async () => {
    const { POST } = await import("@/app/api/tools/voice-to-doc/route");
    const res = await POST(form());
    const json = await res.json();
    if (res.status === 400) throw new Error(`docType not accepted: ${JSON.stringify(json)}`);
    expect(res.status).toBe(200);
    expect(json).toMatchObject({ status: "done", downloadUrl: expect.any(String), filename: expect.stringMatching(/^voice-meeting-notes-\d+\.pdf$/) });
    expect(await balance(h.db, USER_A)).toBe(90);
    expect(h.tables.files.some((f) => f.filename === json.filename)).toBe(true);
  });
  it("transcription failure → refunded, safe message", async () => {
    state.summarize = async () => { throw new OpenAI.APIError(500, undefined, "server error", new Headers()); };
    const { POST } = await import("@/app/api/tools/voice-to-doc/route");
    const res = await POST(form());
    expect(res.status).toBe(503);
    expect(await balance(h.db, USER_A)).toBe(100);
  });
});

// ── Streaming chat routes ─────────────────────────────────────────────────
const SESSION = "cccccccc-0000-4000-8000-000000000001";
const WORKSPACE = "dddddddd-0000-4000-8000-000000000001";

const STREAMING = [
  {
    name: "chat (Chat with PDF)", tool: "chat",
    setup: () => { h.tables.chat_sessions = [{ id: SESSION, user_id: USER_A, file_ids: [FILE_ID] }]; h.tables.chat_messages = []; },
    call: async (signal?: AbortSignal) => (await import("@/app/api/tools/chat/message/route")).POST(post({ sessionId: SESSION, message: "What is on page 1?" }, signal)),
    answers: () => h.tables.chat_messages.filter((m) => m.role === "assistant"),
    answerTable: "chat_messages",
    tokenKey: "text",
  },
  {
    name: "Brain chat", tool: "brain-chat",
    setup: () => { h.tables.brain_workspaces = [{ id: WORKSPACE, user_id: USER_A, file_ids: [FILE_ID] }]; h.tables.brain_sessions = []; h.tables.brain_messages = []; h.tables.brain_agents = []; },
    call: async (signal?: AbortSignal) => (await import("@/app/api/brain/workspaces/[id]/chat/route")).POST(
      post({ message: "Summarise the contracts" }, signal), { params: Promise.resolve({ id: WORKSPACE }) }),
    answers: () => h.tables.brain_messages.filter((m) => m.role === "assistant"),
    answerTable: "brain_messages",
    tokenKey: "token",
  },
] as const;

describe("chat retention (BUG-047)", () => {
  it("an expired chat session → 410, nothing charged, no job", async () => {
    h.tables.chat_sessions = [{ id: SESSION, user_id: USER_A, file_ids: [FILE_ID], expires_at: new Date(Date.now() - 60_000).toISOString() }];
    h.tables.chat_messages = [];
    const jobsBefore = (await h.db.query(`select count(*)::int n from public.tool_jobs where tool_slug = 'chat'`)).rows[0];
    const res = await (await import("@/app/api/tools/chat/message/route")).POST(post({ sessionId: SESSION, message: "Still there?" }));
    expect(res.status).toBe(410);
    expect((await res.json()).error).toMatch(/expired/i);
    expect(await balance(h.db, USER_A)).toBe(100);
    expect((await h.db.query(`select count(*)::int n from public.tool_jobs where tool_slug = 'chat'`)).rows[0]).toEqual(jobsBefore);
    expect(h.tables.chat_messages).toHaveLength(0);
  });
});

describe.each(STREAMING)("$name (streaming)", ({ tool, setup, call, answers, answerTable, tokenKey }) => {
  beforeEach(() => setup());

  it("delivered (streamed + saved) → charged once, job done, same SSE events", async () => {
    const res = await call();
    expect(res.headers.get("content-type")).toBe("text/event-stream");
    const events = await readSse(res);
    expect(events.filter((e) => e.includes(`"${tokenKey}"`)).map((e) => JSON.parse(e)[tokenKey]).join("")).toBe("Hello world");
    if (tool === "chat") expect(events.at(-1)).toBe(JSON.stringify({ done: true }));
    else expect(events.at(-1)).toBe("[DONE]");
    expect(answers()).toHaveLength(1);
    expect(await balance(h.db, USER_A)).toBe(95);
    expect(await lastJob(h, tool)).toMatchObject({ status: "done", refunded_at: null });
  });

  it("provider fails mid-stream → error event, refunded once", async () => {
    state.stream = () => (async function* () { yield { choices: [{ delta: { content: "Hel" } }] }; throw new OpenAI.APIError(502, undefined, "bad gateway", new Headers()); })();
    const events = await readSse(await call());
    expect(events.at(-1)).toBe(JSON.stringify({ error: "Stream failed" }));
    const job = await lastJob(h, tool);
    expect(job).toMatchObject({ status: "failed", failure_code: "ai_unavailable" });
    expect(await refundsFor(h, job.id)).toBe(1);
    expect(await balance(h.db, USER_A)).toBe(100);
    expect(answers()).toHaveLength(0);
  });

  it("rate limited before the first token → refunded", async () => {
    state.stream = () => { throw rateLimit(); };
    await readSse(await call());
    expect((await lastJob(h, tool)).failure_code).toBe("ai_rate_limited");
    expect(await balance(h.db, USER_A)).toBe(100);
  });

  it("answer can't be saved → not delivered → refunded", async () => {
    // fail the assistant insert (the user message, if any, was inserted earlier)
    const orig = (h.service as { from: (t: string) => unknown }).from;
    let inserts = 0;
    (h.service as { from: (t: string) => unknown }).from = (t: string) => {
      const q = orig(t) as { insert: (r: Record<string, unknown>) => unknown };
      if (t === answerTable) {
        const ins = q.insert.bind(q);
        q.insert = (r: Record<string, unknown>) => { inserts++; if (r.role === "assistant") h.failInsert.add(answerTable); return ins(r); };
      }
      return q;
    };
    try {
      const events = await readSse(await call());
      expect(events.at(-1)).toBe(JSON.stringify({ error: "Stream failed" }));
      expect(inserts).toBeGreaterThan(0);
      expect(await balance(h.db, USER_A)).toBe(100);
    } finally {
      (h.service as { from: unknown }).from = orig;
    }
  });

  it("client disconnects mid-answer → provider aborted, job failed and refunded once", async () => {
    const ctrl = new AbortController();
    let aborted = false;
    state.stream = (signal) => (async function* () {
      yield { choices: [{ delta: { content: "partial" } }] };
      await new Promise<void>((resolve) => signal?.addEventListener("abort", () => { aborted = true; resolve(); }, { once: true }));
      throw Object.assign(new Error("aborted"), { name: "AbortError" });
    })();
    const res = await call(ctrl.signal);
    const reader = res.body!.getReader();
    await reader.read(); // first token arrives
    ctrl.abort();
    await reader.cancel();
    await vi.waitFor(async () => expect((await lastJob(h, tool)).status).toBe("failed"));
    const job = await lastJob(h, tool);
    expect(aborted).toBe(true);
    expect(job.failure_code).toBe("client_disconnected");
    expect(await refundsFor(h, job.id)).toBe(1);
    expect(await balance(h.db, USER_A)).toBe(100);
  });

  it("server killed mid-stream → expiry refund; a later reconcile is a no-op", async () => {
    let hang!: () => void;
    state.stream = () => (async function* () {
      yield { choices: [{ delta: { content: "partial" } }] };
      await new Promise<void>((r) => { hang = r; });
    })();
    const res = await call();
    const reader = res.body!.getReader();
    await reader.read();
    const job = await lastJob(h, tool);
    expect(job.status).toBe("processing");
    await expire(h.db, job.id);
    await h.db.query(`select public.reconcile_expired_tool_jobs()`);
    expect(await balance(h.db, USER_A)).toBe(100);
    // If the process somehow resumes, completion is refused and nothing is charged again.
    hang();
    while (!(await reader.read()).done) { /* drain */ }
    expect(await refundsFor(h, job.id)).toBe(1);
    expect(await balance(h.db, USER_A)).toBe(100);
    expect((await lastJob(h, tool)).status).toBe("failed");
  });

  it("insufficient credits → 402 JSON, provider never called", async () => {
    await setBalance(h.db, USER_A, 4);
    const spy = vi.fn(() => tokens("x")());
    state.stream = spy;
    const res = await call();
    expect(res.status).toBe(402);
    expect(spy).not.toHaveBeenCalled();
  });

  it("unauthorized → 401", async () => {
    state.user = null;
    expect((await call()).status).toBe(401);
  });

  it("job params hold ids only — never the message or document text", async () => {
    await readSse(await call());
    const params = JSON.stringify((await lastJob(h, tool)).params);
    expect(params).not.toMatch(/page 1|contracts|synthetic/i);
  });
});
