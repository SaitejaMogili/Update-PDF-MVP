import Link from "next/link";
import { effectiveDateLabel, legalIsDraft } from "@/lib/config/legal";

const COBALT = "linear-gradient(135deg, #2563EB 0%, #38BDF8 100%)";

export type LegalSection = { id: string; title: string; body: React.ReactNode };

/** Shared layout for /privacy and /terms (server component). */
export function LegalPage({ title, intro, sections }: {
  title: string;
  intro: React.ReactNode;
  sections: LegalSection[];
}) {
  return (
    <div className="min-h-screen bg-white">
      <header className="border-b border-slate-100">
        <div className="mx-auto flex max-w-3xl items-center justify-between px-6 py-4">
          <Link href="/" className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <span className="flex h-6 w-6 items-center justify-center rounded text-[10px] font-bold text-white" style={{ background: COBALT }}>U</span>
            UpdatePDF
          </Link>
          <nav className="flex gap-4 text-xs text-slate-500">
            <Link href="/privacy" className="hover:text-slate-800">Privacy</Link>
            <Link href="/terms" className="hover:text-slate-800">Terms</Link>
          </nav>
        </div>
      </header>

      <main className="mx-auto max-w-3xl px-6 py-12">
        {legalIsDraft() && (
          <div role="note" data-testid="legal-draft" className="mb-8 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            <strong>Draft.</strong> This document is awaiting the operator&apos;s details and legal review. It is not yet in effect.
          </div>
        )}

        <h1 className="font-[family-name:var(--font-plus-jakarta-sans)] text-3xl font-bold tracking-tight text-slate-900">{title}</h1>
        <p className="mt-2 text-sm text-slate-500">Effective {effectiveDateLabel()}</p>
        <div className="mt-6 space-y-3 text-[15px] leading-relaxed text-slate-700">{intro}</div>

        <nav aria-label="Contents" className="mt-8 rounded-lg border border-slate-200 bg-slate-50 p-4">
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Contents</p>
          <ol className="grid list-decimal gap-1 pl-5 text-sm text-blue-700 sm:grid-cols-2">
            {sections.map((s) => (
              <li key={s.id}><a href={`#${s.id}`} className="hover:underline">{s.title}</a></li>
            ))}
          </ol>
        </nav>

        <div className="mt-10 space-y-10">
          {sections.map((s, i) => (
            <section key={s.id} id={s.id} className="scroll-mt-6">
              <h2 className="font-[family-name:var(--font-plus-jakarta-sans)] text-xl font-semibold text-slate-900">
                {i + 1}. {s.title}
              </h2>
              <div className="mt-3 space-y-3 text-[15px] leading-relaxed text-slate-700 [&_a]:text-blue-700 [&_a]:underline [&_li]:mt-1 [&_strong]:text-slate-900 [&_table]:w-full [&_table]:text-left [&_table]:text-sm [&_td]:border-t [&_td]:border-slate-200 [&_td]:py-2 [&_td]:pr-3 [&_td]:align-top [&_th]:py-2 [&_th]:pr-3 [&_th]:font-semibold [&_th]:text-slate-900 [&_ul]:list-disc [&_ul]:pl-5">
                {s.body}
              </div>
            </section>
          ))}
        </div>
      </main>

      <footer className="border-t border-slate-100 px-6 py-6 text-center text-xs text-slate-400">
        © {new Date().getFullYear()} UpdatePDF · <Link href="/privacy" className="hover:text-slate-600">Privacy</Link> · <Link href="/terms" className="hover:text-slate-600">Terms</Link>
      </footer>
    </div>
  );
}
