/**
 * User-facing retention promises must match the real deletion schedule.
 * If someone changes the retention defaults, the cleanup cron or the chat expiry,
 * this fails until lib/config/retention-copy.ts is updated (and vice versa).
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { retention } from "@/lib/config/retention";
import { AI_FILE_NOTICE, CHAT_NOTICE, FILE_NOTICE, PDFCO_FILE_NOTICE, PRICING_NOTICE, RETENTION_COPY, VOICE_NOTICE } from "@/lib/config/retention-copy";

const FRONTEND = fileURLToPath(new URL("../../", import.meta.url));
const vercel = JSON.parse(readFileSync(join(FRONTEND, "vercel.json"), "utf8")) as { crons: { path: string; schedule: string }[] };

/** Hours between runs for the simple cron shapes we use ("M H * * *" daily, "*\/N * * * *"). */
function cronIntervalHours(schedule: string): number {
  const [min, hour, dom, mon, dow] = schedule.trim().split(/\s+/);
  if (dom !== "*" || mon !== "*" || dow !== "*") throw new Error(`unsupported cron ${schedule}`);
  if (/^\d+$/.test(min) && /^\d+$/.test(hour)) return 24;
  const every = /^\*\/(\d+)$/.exec(min);
  if (every && hour === "*") return Number(every[1]) / 60;
  throw new Error(`unsupported cron ${schedule}`);
}

describe("retention promises match the schedule", () => {
  const cfg = retention({});
  const cleanup = vercel.crons.find((c) => c.path === "/api/internal/cleanup-files");

  it("a cleanup cron exists", () => {
    expect(cleanup).toBeDefined();
  });

  it(`"usable for ${RETENTION_COPY.usableHours} hour" = FILE_RETENTION_MINUTES default`, () => {
    expect(cfg.fileMinutes).toBe(RETENTION_COPY.usableHours * 60);
  });

  it(`"deleted within ${RETENTION_COPY.deletedWithinHours} hours" covers retention + grace + time between cleanup runs`, () => {
    const worstCaseHours = cfg.fileMinutes / 60 + cfg.cleanupGraceSeconds / 3600 + cronIntervalHours(cleanup!.schedule);
    expect(worstCaseHours).toBeLessThanOrEqual(RETENTION_COPY.deletedWithinHours);
  });

  it(`"chat kept ${RETENTION_COPY.chatDays} days" = chat_sessions.expires_at default`, () => {
    const init = readFileSync(join(FRONTEND, "../supabase/migrations/0001_init.sql"), "utf8");
    const m = /create table chat_sessions[\s\S]*?expires_at timestamptz default \(now\(\) \+ interval '(\d+) days'\)/.exec(init);
    expect(Number(m?.[1])).toBe(RETENTION_COPY.chatDays);
  });

  it("notices state the numbers and the providers", () => {
    for (const n of [FILE_NOTICE, PDFCO_FILE_NOTICE, AI_FILE_NOTICE, PRICING_NOTICE]) {
      expect(n).toContain(`${RETENTION_COPY.deletedWithinHours} hours`);
    }
    expect(PDFCO_FILE_NOTICE).toContain("PDF.co");
    expect(AI_FILE_NOTICE).toContain("OpenAI");
    expect(CHAT_NOTICE).toContain(`${RETENTION_COPY.chatDays} days`);
    expect(VOICE_NOTICE).toContain("OpenAI");
  });

  it("no page still makes the old, inaccurate claims", () => {
    const stale = [/automatically deleted after 1 hour/i, /never stored beyond/i, /we never read your documents/i, /files deleted after 1 hour/i];
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.(tsx?|mdx?)$/.test(name) && stale.some((r) => r.test(readFileSync(p, "utf8")))) hits.push(p);
      }
    };
    walk(join(FRONTEND, "src"));
    expect(hits).toEqual([]);
  });
});
