/**
 * Privacy Policy and Terms: rendered text must match the real retention schedule and
 * processor list, the pages must be reachable without signing in, and the draft
 * notice must stay up until the founder's details and legal review are in.
 */
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import PrivacyPage from "@/app/privacy/page";
import TermsPage from "@/app/terms/page";
import { LEGAL, legalIsDraft, orTbd } from "@/lib/config/legal";
import { RETENTION_COPY as R } from "@/lib/config/retention-copy";
import { retention } from "@/lib/config/retention";

const FRONTEND = fileURLToPath(new URL("../../", import.meta.url));
const read = (p: string) => readFileSync(join(FRONTEND, p), "utf8");

/** Visible text of a page: tags stripped, entities decoded, whitespace collapsed. */
function text(page: () => React.ReactElement): string {
  return renderToStaticMarkup(createElement(page))
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");
}

const privacy = text(PrivacyPage);
const terms = text(TermsPage);
const PROCESSORS = ["Supabase", "Vercel", "Stripe", "PDF.co", "OpenAI"];

describe("Privacy Policy", () => {
  it("states the real retention periods", () => {
    expect(privacy).toContain(`Usable for ${R.usableHours} hour, then refused and permanently deleted within ${R.deletedWithinHours} hours`);
    expect(privacy).toContain(`${R.chatDays} days, then deleted`);
    expect(privacy).toContain(`Document Brain: the original PDF ${R.brainFileDays} days`);
    expect(privacy).toContain(`up to ${R.backupDays} days`);
    expect(privacy).toMatch(/Voice recordings Not stored by us/);
  });

  it("Brain file days in the copy = BRAIN_FILE_RETENTION_DAYS default", () => {
    expect(retention({}).brainFileDays).toBe(R.brainFileDays);
  });

  it("names every processor, and the same ones as the data lifecycle review", () => {
    for (const p of PROCESSORS) expect(privacy).toContain(p);
    const review = read("../docs/PRIVACY_DATA_LIFECYCLE.md");
    const table = review.split("## 2.")[1].split("## 3.")[0];
    const reviewed = [...table.matchAll(/^\| \*\*([^*]+)\*\* \|/gm)].map((m) => m[1]).sort();
    expect(reviewed).toEqual([...PROCESSORS].sort());
  });

  it("makes no claims the code doesn't support", () => {
    expect(privacy).not.toMatch(/deleted after 1 hour/i);
    expect(privacy).toContain("We do not use advertising or analytics trackers");
    // if analytics or error tracking is added, this fails until the policy is updated
    const pkg = read("package.json");
    expect(pkg).not.toMatch(/"(posthog-js|posthog-node|@sentry\/nextjs|@vercel\/analytics|react-ga4)"/);
  });

  it("tells users how to delete their data", () => {
    expect(privacy).toContain("Delete your account");
    expect(privacy).toContain(`permanently deleted within ${R.deletedWithinHours} hours`);
  });
});

describe("Terms of Service", () => {
  it("covers credits, renewal, refunds and cancellation", () => {
    expect(terms).toContain("returned automatically");
    expect(terms).toContain("renew automatically");
    expect(terms).toContain("unused credits do not roll over");
    // matches the deletion guard (BUG-050): deletion is refused while a subscription can renew
    expect(terms).toContain("Cancel your subscription before deleting your account");
    expect(terms).toContain("unavailable while a subscription can still renew");
  });

  it("forbids cheque and invoice fraud and disclaims professional advice", () => {
    expect(terms).toMatch(/cheques, invoices or other documents for fraud/);
    expect(terms).toContain("does not provide legal, financial, tax or other professional advice");
  });

  it("states the same file retention as the privacy policy", () => {
    expect(terms).toContain(`after ${R.usableHours} hour and are deleted within ${R.deletedWithinHours} hours`);
  });
});

describe("draft status", () => {
  it("both pages show the draft notice while details or review are missing", () => {
    expect(legalIsDraft()).toBe(true);
    for (const page of [PrivacyPage, TermsPage]) {
      expect(renderToStaticMarkup(createElement(page))).toContain('data-testid="legal-draft"');
    }
    expect(privacy).toContain(orTbd(null));
  });

  it("the notice goes only when every detail is filled in and the pages are reviewed", () => {
    const full = { ...LEGAL, operator: "Example LLC", address: "1 Main St", contactEmail: "privacy@example.com", governingLaw: "Delaware, USA", reviewed: true };
    expect(legalIsDraft(full)).toBe(false);
    expect(legalIsDraft({ ...full, reviewed: false })).toBe(true);
    expect(legalIsDraft({ ...full, contactEmail: null })).toBe(true);
  });
});

describe("links and access", () => {
  it("sign-up, the homepage footer and pricing link to both pages", () => {
    for (const f of ["src/app/(auth)/signup/_components/signup-form.tsx", "src/app/page.tsx", "src/app/pricing/page.tsx"]) {
      const src = read(f);
      expect(src, f).toContain('href="/privacy"');
      expect(src, f).toContain('href="/terms"');
    }
  });

  it("the pages are public (not behind sign-in)", () => {
    const proxy = read("src/proxy.ts");
    const protectedPaths = /protectedPaths = \[([^\]]+)\]/.exec(proxy)![1];
    expect(protectedPaths).not.toMatch(/privacy|terms/);
  });
});
