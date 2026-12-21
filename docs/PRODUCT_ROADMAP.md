# UpdatePDF — Product Roadmap

Based on the 2026-12-22 audit. Rule: **no new features until the beta gates in `LAUNCH_CHECKLIST.md` pass.**
Pace assumption: 1.5–2 focused hours/day (~10–12 h/week). Dates are targets, not promises.

## Phase 0 — Fix & secure (≈ 2–3 weeks, ~20–25 h)
- Database security holes (BUG-001/012/015)
- Cheque crash, fonts (₹, line breaks), template crashes
- PDF.co tools: Compress, PDF→Word, PDF→JPG/PNG, Edit, Fill form
- Text extraction (BUG-009), file auto-delete (BUG-010)
- Founder logged-in test pass

**Exit:** all basic + conversion tools GREEN end-to-end.

## Phase 1 — Closed beta (≈ weeks 3–5, ~15–20 h)
- Add OpenAI key; test Chat, Summarize, Translate, Health Score; measure cost per run
- Stripe test mode end-to-end; pricing decision
- Terms + Privacy pages, rate limiting
- Vercel preview deploy (with approval); invite 10–20 people you know

**Exit:** 10+ real users completed a task; no S1/S2 bugs open.

## Phase 2 — Public beta (≈ weeks 6–8, ~15–20 h)
- Public (no-login) pages for the top basic tools, with usage limits — needed for SEO and ads
- Sitemap, robots, per-tool SEO pages, analytics, error monitoring
- Launch on Product Hunt / Reddit / communities

**Exit:** 100 genuine users; first paying customer.

## Phase 3 — After beta (month 3+), only if users ask
- Document Brain polish (indexing, multi-doc chat)
- Voice → Document
- More conversions (Word/Excel/PPT → PDF, PDF → Excel)
- Templates: AI assist, free-tier watermark, more templates
- E-signatures, Google sign-in, Library Health, knowledge graph

## Parked (idea list — evaluate with the diary template before building)
- AI learning tools (flashcards, quizzes, mind maps)
- Browser extension, API access, team workspaces
- Advertising (needs public pages + traffic first)
