/**
 * A fake PDF.co for mocked tests. Routes fetch() calls by URL and records every request.
 * MOCKED — no network, no PDF.co credits.
 */
import { vi } from "vitest";

export interface Recorded { method: string; url: string; body: Record<string, unknown> | null; headers: Record<string, string> }
type Reply = Response | (() => Response | Promise<Response>);

export const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
export const bytes = (b: Uint8Array, type = "application/octet-stream") =>
  new Response(Buffer.from(b), { status: 200, headers: { "content-type": type, "content-length": String(b.length) } });

export function mockFetch(routes: Record<string, Reply | Reply[]>) {
  const calls: Recorded[] = [];
  const queues = new Map(Object.entries(routes).map(([k, v]) => [k, Array.isArray(v) ? [...v] : [v]]));
  const fn = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    let body: Record<string, unknown> | null = null;
    if (typeof init?.body === "string") body = JSON.parse(init.body);
    calls.push({ method: init?.method ?? "GET", url, body, headers });
    const key = [...queues.keys()].find((k) => url === k || url.endsWith(k));
    if (!key) return new Response("not mocked: " + url, { status: 599 });
    const q = queues.get(key)!;
    const reply = q.length > 1 ? q.shift()! : q[0];
    return typeof reply === "function" ? reply() : reply.clone();
  });
  vi.stubGlobal("fetch", fn);
  return { calls, fn, starts: (path: string) => calls.filter((c) => c.url === `https://api.pdf.co${path}`) };
}

export const RESULT = "https://pdf-temp-files.s3.us-west-2.amazonaws.com/synthetic";
