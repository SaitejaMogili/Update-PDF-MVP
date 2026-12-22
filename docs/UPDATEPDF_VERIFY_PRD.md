# UpdatePDF Verify — Document Integrity & Tampering Detection (PRD)

**Status:** Proposal, written 2026-12-22. **Not implemented. Nothing here is built.**
**Timing:** post-beta premium feature. It starts only after the beta gates in `LAUNCH_CHECKLIST.md` pass: security fixes, automatic file deletion, logged-in testing and beta launch.
**Owner:** founder. **Category:** Document intelligence, security and forensics.

> **Ground rules (non-negotiable, apply to every section)**
> 1. A scan reports **observations, not verdicts**. The absence of findings never proves a document is genuine.
> 2. Modified does not mean fraudulent. Signing, form filling, annotation, scanning and re-saving all change files legitimately.
> 3. The product never rejects a person or makes an immigration, employment or financial decision. It offers no "reject" or "fake" flag and no auto-decision API. A human reviews; issuers verify.
> 4. Customer documents are **not sent to third-party AI or processing providers by default**, PDF.co included.
> 5. No feature helps anyone hide modifications or evade detection: no "clean metadata to pass checks" and no "what would pass" advice.
> 6. Development and testing use synthetic documents only. No real visas, passports or personal records.

---

## 1. Vision, customers and use cases

**Vision.** Give recruiters, HR teams, consultants and verifiers a fast, affordable first-pass integrity check. It shows **what in a file looks inconsistent and why**, with honest uncertainty, so they know what to verify with the issuer.

**Tagline:** *Detect suspicious alterations. Verify document integrity. Make informed decisions.*

| Segment | Use case | Notes |
|---|---|---|
| Recruitment agencies (WestHire pilot) | Screen candidate letters, certificates and payslips before submission | Highest fit; founder knows the workflow |
| Corporate HR | Employment and experience-letter review | |
| Immigration consultants | Preliminary checks on supporting documents | Never a substitute for government verification |
| Background verification firms | Supporting evidence in investigations | US FCRA implications (see §17) |
| Universities | Transcript and degree review | |
| Banks, fintech, lenders, real estate | Bank statements, payslips, tax forms | |
| Insurance | Claim document review | |
| Law firms | Contract revision history | Revision analysis and comparison are the most valuable here |

**Document families:** immigration (visa copies, passport copies, work permits, I-797, I-20, EAD copies), employment (offer, experience and employment letters), education (degrees, transcripts, mark sheets), financial (bank statements, payslips, invoices, tax documents), identity-document copies, legal (agreements, contracts, signed documents).
**Out of scope:** physical document examination (holograms, UV, paper), verifying originals, and identifying *who* edited a file.

## 2. Feature inventory and phased MVP

| # | Feature | What it reports | Phase |
|---|---|---|---|
| F1 | Metadata scanner | Info dictionary + XMP: creator/producer, created/modified dates, toolchain, mismatches | 1 |
| F2 | File structure analysis | Incremental updates, xref/trailer anomalies, orphaned objects, JavaScript, embedded files | 1 |
| F3 | Revision analysis | Count of saved revisions; recover and render earlier revisions where bytes remain | 2 |
| F4 | Digital signature validation | Signature integrity, certificate chain/trust, changes after signing | 2 |
| F5 | Original vs current comparison | Text, visual and structural diff against a trusted reference the user supplies | 2 |
| F6 | Font consistency | Fonts and subsets used per text run; outliers inside a field or line | 2 |
| F7 | Hidden/overlaid content | White-on-white text, covered objects, text under images, off-page content | 2 |
| F8 | OCR vs embedded text | Differences between what is visible (OCR) and the text layer | 3 |
| F9 | Date consistency | Contradictory dates: issue after expiry, metadata vs printed date, weekday mismatch | 3 |
| F10 | QR / barcode decode | Decoded payload vs visible fields (e.g. MRZ check digits on passport copies) | 3 |
| F11 | Image forensics | Region inconsistencies (noise, recompression, copy-move): probabilistic | 3 |
| F12 | Interactive viewer | Page viewer with highlighted regions and linked findings | 4 |
| F13 | Integrity report (PDF) | Findings, evidence, limitations and next steps, built with our PDF engine | 4 |
| F14 | AI plain-language summary | Explains **structured findings** only. Off by default (§17) | 4 |
| F15 | Bulk scanning | Many documents per batch, CSV/ZIP summary | 6 |
| F16 | Business API | Programmatic scans and webhooks. Returns findings, never decisions | 6 |
| F17 | Issuer verification | Links/workflows to official checks (e.g. USCIS case status, university registrars) where authorized | Later; per-issuer |

**MVP = Phases 1–2 + a basic report.** That covers metadata, structure, revisions, signatures and comparison. These are the **high-confidence, explainable** checks. Probabilistic image analysis comes later, behind clear labelling.

## 3. PDF metadata and structural analysis (F1, F2)

- **Read:** Info dictionary (Creator, Producer, CreationDate, ModDate) and the XMP stream (`xmp:CreateDate`, `xmp:ModifyDate`, `xmpMM:History`, `pdf:Producer`, DocumentID/InstanceID).
- **Inconsistencies reported:**
  - Info vs XMP disagreements.
  - ModDate earlier than CreationDate.
  - Dates in the future.
  - A consumer editor or online "PDF editor" producer on a document type normally issued by enterprise systems. This is reported as context, **never** as proof.
  - Generation toolchain changes between revisions.
- **Structure:**
  - Number of `%%EOF` / `startxref` sections (incremental updates).
  - Broken or repaired xref.
  - Objects not reachable from the catalog.
  - Annotations, form fields, JavaScript, embedded files and OCG layers.
  - Linearization broken by later edits.
- **Feasibility:** high. Phase 1 can run **in our existing Node stack** (pdf-lib + raw byte scanning for `startxref` / `%%EOF`), with no new service. This de-risks the first release.
- **Images (JPG/PNG):** EXIF/XMP via a vetted parser (e.g. `exifr` in Node, or ExifTool in the Python service). Missing metadata is normal (messaging apps strip it) and is reported neutrally.

## 4. Recoverable revision analysis (F3)

- PDFs saved with **incremental updates** append changes and keep earlier bytes. Truncating the file at an earlier `%%EOF` often yields the earlier revision, which can be rendered and diffed against the current one.
- **The report states:** "N saved revisions. Revision 1 → 2 changed: page 1 text in region X." With side-by-side renders.
- **Legitimate causes** (always listed alongside): form filling, annotations/comments, digital signatures (each signature normally adds a revision), and "save" in many viewers.
- **Limits:** a full re-save, "print to PDF", optimisation or flattening removes history. **No revisions means nothing**, and the report says so.
- **Feasibility:** high where the history exists. Pure byte work; can live in Node or Python (qpdf/pikepdf for robust parsing of damaged files).

## 5. Digital signatures and certificates (F4)

- **Validate:** byte-range coverage, digest integrity, signer certificate chain, revocation (OCSP/CRL where reachable), timestamp tokens, and the DocMDP/FieldMDP permissions.
- **Changes after signing:** classify them as **allowed** (form fill or annotations permitted by DocMDP) or **not allowed** (content changes). pyHanko's difference analysis covers this.
- **Trust:** report "valid signature, signer certificate not in trusted roots" separately from "invalid". Trust lists to evaluate: Adobe AATL, EU LOTL. Cost and licensing need checking (§13).
- **Report wording:**
  - "Signature mathematically valid; document unchanged since signing."
  - "Changed after signing in ways the signer did not permit."
- **Out of scope:** asserting the signer's real-world identity beyond the certificate.

## 6. OCR and consistency checks (F8, F9, F10)

- **OCR vs text layer:** run OCR on rendered pages and compare it with the embedded text. Differences can indicate overlays: visible text that is not in the text layer, or the reverse.
- **Date logic:** parse dates per field. Flag issue > expiry, validity periods that don't match the document type's typical rules (configurable per template), metadata date after the printed issue date, and impossible dates.
- **Codes:** decode QR/barcodes and passport-copy MRZ (check digits per ICAO 9303). Compare decoded values with the visible fields.
- **Engine:** Tesseract (self-hosted) by default. Third-party OCR (PDF.co, cloud OCR) only with explicit opt-in (§17).
- **Feasibility:** OCR accuracy drops on low-quality phone photos, so findings carry an OCR confidence score and low-confidence results are suppressed.

## 7. Image manipulation anomaly detection (F11)

- **Candidate techniques:**
  - Noise/residual inconsistency maps.
  - JPEG double-compression / quantization-table analysis.
  - Copy-move detection (keypoint matching).
  - Edge/halo detection around text boxes.
  - Error Level Analysis, as a visual aid only (it has high false-positive rates).
- **Output:** a heat-map overlay with "region shows inconsistent compression vs the rest of the page" plus a **probabilistic** label. Never "edited".
- **Hard limits:**
  - Skilled edits, re-photographed screens and repeated recompression defeat these methods.
  - Phone photos of paper vary widely.
  - Expect a meaningful false-positive rate.
- **Ships only** with benchmarked thresholds (§16) and a visible "experimental / probabilistic" badge.

## 8. Original vs current comparison (F5)

- The user uploads a **trusted reference** (e.g. the copy the issuer emailed) plus the document under review.
- **Diffs:**
  - Text diff per page (embedded text, or OCR when scanned).
  - Visual diff (rendered pages aligned and subtracted, with changed regions boxed).
  - Structural diff (metadata, fonts, object counts).
- **Confidence:** the highest-confidence feature. It reports **observable differences**, not intent.
- **Alignment:** scanned or photographed copies need deskew/registration (OpenCV). Report the alignment quality.

## 9. Interactive viewer (F12)

- A `'use client'` component, dynamically imported (CLAUDE.md rule 23), using PDF.js. Pages are rendered with findings as coloured boxes; clicking a box opens its finding card and vice versa.
- **Finding card:** check name, observation, evidence (crop/render/values), severity, legitimate explanations, recommended next step.
- **Layers:** revisions, OCR text, image heat-map (each toggleable).
- **Rendering of revisions:** server-generated images (signed URLs), so the client never handles raw byte truncation.

## 10. Evidence model and uncertainty

**Finding schema (JSON):**

```
{ check, status: "observed" | "not_observed" | "not_applicable" | "could_not_run",
  severity: "info" | "low" | "review" | "high",
  confidence: 0–1 (calibrated per check, §16),
  location: { page, bbox? }, evidence: {...},
  legitimate_explanations: [...], next_step }
```

**Overall summary (never a pass/fail):**

| Label | Meaning |
|---|---|
| **No indicators found in the checks performed** | Lists which checks ran. "This does not establish authenticity." |
| **Review recommended** | ≥1 finding of severity `review` |
| **Significant indicators** | ≥1 `high` finding, e.g. a broken signature, prohibited post-signing change, or reference diff in a key field |

- Every report has a **"Checks not performed"** list, e.g. issuer verification and image analysis on scanned PDFs, and a **limitations** section.
- Aggregation rules are deterministic and versioned (`ruleset_version` stored on each scan). AI never decides a label.

## 11. Downloadable PDF report (F13)

- Built with our shared PDF engine (`lib/pdf/*`: Unicode fonts, wrapping, page breaks). No new renderer.
- **Contents:**
  - Cover with summary label and scan ID, file SHA-256, timestamps and ruleset version.
  - Findings with evidence images.
  - Checks performed and not performed.
  - Limitations and a human-review statement.
- **Watermark:** "Integrity analysis — not a determination of authenticity" on every page.
- **Retention:** the report follows the same retention rules as other outputs (§17). Downloads only through signed URLs (rule 4; migration 0014 already enforces this).

## 12. Bulk processing and enterprise API (F15, F16)

- **Bulk needs the Stage 2 queue** (BullMQ/worker, per `JOB_PROCESSING_PROPOSAL.md`). Per-document jobs run under a batch ID, each charged and refunded independently through the durable job lifecycle.
- **API:**
  - API keys per organization (hashed and scoped).
  - Endpoints: `POST /v1/scans` → `202 {scanId}`; `GET /v1/scans/{id}` → findings JSON; webhooks signed with HMAC.
  - Rate limits per key.
- **Terms of use** forbid automated adverse decisions based solely on the output. The API never returns a decision field.
- **Business plan only.** Data-processing agreement (DPA) required.

## 13. Open-source libraries: licences and infrastructure

Licences are from recall and **must be re-verified** (legal review) before adoption.

| Library | Use | Licence (to verify) | Notes |
|---|---|---|---|
| pdf-lib (already used) | Metadata, objects, report rendering | MIT | Phase 1 in Node |
| PDF.js | Viewer, rendering, text | Apache-2.0 | Client viewer; server render via `pdfjs-dist` + canvas or a Python renderer |
| qpdf | Robust structure/xref, damaged files | Apache-2.0 | C++ binary |
| pikepdf | Python access to qpdf | MPL-2.0 | File-level copyleft; fine if unmodified |
| pyHanko | Signature validation, post-sign diff | MIT | Needs trust roots |
| ExifTool | Image/PDF metadata | Perl Artistic / GPL | Run as a separate process (CLI). Licensing review before bundling |
| OpenCV | Alignment, image forensics | Apache-2.0 (4.5+) | Large binary |
| Tesseract | OCR | Apache-2.0 | Needs language data; CPU heavy |
| zxing-cpp / pyzbar | QR/barcode | Apache-2.0 / MIT | pyzbar wraps zbar (LGPL) |
| PyMuPDF | Rendering/text | **AGPL** or commercial | **Avoid** unless a commercial licence is bought |

**Infrastructure (proposed):**
- An **isolated Python/FastAPI forensic service** in a container on Railway or Fly.io (per the stack rules).
- **Locked down:** no outbound internet except OCSP/CRL, read-only filesystem, a temp dir wiped per job, CPU/memory/time limits per job, and no persistent storage.
- **Malicious-PDF hardening:** parse untrusted files with resource limits, never execute embedded JavaScript, run as a non-root user, keep a seccomp profile.
- **Phase 1 needs no new service** (Node only). The Python service arrives in Phase 2 (signatures, robust revisions) and Phase 3 (OCR/OpenCV).

## 14. Integration with the current stack

| Concern | How |
|---|---|
| Upload | Existing `/api/upload` signed upload; PDF, JPG, PNG; size cap (e.g. 25 MB) |
| Route | `app/api/tools/verify/route.ts` → auth, zod (strict), `runJob` (durable lifecycle: atomic charge, single refund, expiry reconciliation) |
| Duration | Phase 1 runs inline (Node, `maxDuration` 60). Phases 2–3 call the forensic service with a timeout below `maxDuration` 300. Bulk and heavy image analysis need the Stage 2 worker |
| Service auth | Next.js → forensic service over HTTPS with a short-lived HMAC-signed request containing a signed Storage URL. The service never gets Supabase keys |
| Data | `verify_scans` (job_id, user_id, sha256, ruleset_version, summary_label, findings jsonb, expires_at) and optionally `verify_findings`. **RLS on by user_id**; users get SELECT only, server writes (same model as `tool_jobs` after 0012) |
| Output | Report PDF via `storeOutput` → `files` row → signed URL only for `done` jobs |
| Credits | Cost per tier in `lib/config/pricing.ts` (rule 18); CLAUDE.md currently lists "Fraud Scan: 10 credits" |
| Analytics/logs | Scan ID, check names, durations and status only. **No file names, extracted text, names or document numbers** (rule 10) |

## 15. Processing costs and monetization

**Costs (estimates; measure in Phase 5 before setting prices):**
- **Phase 1 checks:** milliseconds of CPU in our existing functions. Negligible.
- **Signatures and revisions:** sub-second to a few seconds on the forensic service.
- **OCR and image forensics:** several CPU-seconds per page, so cost scales with pages × DPI. The main cost driver.
- **Fixed:** an always-on (or scale-to-zero) container, plus trust-list access if it isn't free.
- **AI summary (opt-in):** a few cents per report at most, using structured findings only.

**Monetization hypotheses (from the founder brief, unvalidated):**

| Tier | Price | Includes |
|---|---|---|
| Basic scan | Free | Metadata + structure (Phase 1 checks) |
| Advanced scan | $2.99 / document | All checks + PDF report |
| Professional | $29 / mo | Allowance of advanced scans |
| Business | $99 / mo | Bulk, team, API, DPA |

> **Pricing conflict to resolve first:** CLAUDE.md prices a fraud scan at **10 credits**. That earns **$0.095 (Pro) / $0.049 (Business)**, about 30–60× less than the $2.99 hypothesis, and repeats the margin problem in BUG-034. Decide between credits and a separate per-scan price for Verify **before** building.

## 16. Synthetic datasets and evaluation

**Dataset (all synthetic, generated by us, marked "SPECIMEN"):**
1. **Clean originals:** produced by our template engine (invoice, salary slip, offer letter / job description, certificate-style layouts) and by a few other generators (Word export, LibreOffice, browser print), to model real toolchains.
2. **Controlled tampering (ground truth recorded per edit):**
   - Text replaced via incremental update.
   - Overlay box + new text.
   - Font substitution in one field.
   - Date/amount change.
   - Image splice into a scan.
   - Copy-move of a stamp.
   - Signed-then-modified (self-signed test certs from a local test CA).
   - Metadata scrub.
   - Full re-save to hide history.
3. **Legitimate-modification controls:**
   - Form fill, annotation, signature, flattening, compression/optimisation.
   - Scan and photograph of a print, print-to-PDF.
   - Messaging-app recompression.
   These measure false alarms.
4. **Image set:** synthetic ID-style and letter layouts photographed and scanned at varied quality (no real identity documents).

**Measurement:**
- Per check: precision, recall and false-positive rate on the legitimate controls, with confidence intervals.
- Per summary label: confusion matrix against ground truth.
- Track by document family and capture quality.
- **Ship gates (proposed):**
  - Comparison and signature checks: ≥ 95% recall on their tamper types.
  - "Review recommended" false-alarm rate on clean + legitimate controls ≤ 10%, published honestly in the docs.
  - Image forensics stays labelled *experimental* until it beats the agreed thresholds.
- Golden-file regression tests run in CI (vitest/pytest), like the template snapshot tests.
- **No real customer documents in test sets**, the WestHire pilot included. Pilot feedback is collected as anonymised finding outcomes ("finding confirmed / not confirmed by issuer"), never the files.

## 17. Privacy, security, consent and retention

- **Consent and authorization:** the uploader confirms they are authorized to process the document (e.g. a candidate consented). Recorded per scan (timestamp + attestation version).
- **No third parties by default:**
  - Documents stay in our Supabase and the forensic service.
  - PDF.co, cloud OCR and LLMs are **off** for Verify.
  - The AI summary is opt-in per organization. It receives **structured findings with PII redacted** (no images, no extracted text), and the provider's data-retention terms are shown.
- **Retention:**
  - Inputs and outputs are auto-deleted after 1 hour (rule 9; cron).
  - Findings JSON is kept for a short configurable window (proposed 7 days, max 30 on Business) so reports can be re-downloaded, then deleted.
  - Per-scan "delete now" button.
  - The SHA-256 may be kept longer for audit only if the customer enables it.
- **Security:**
  - RLS on all Verify tables.
  - Service-role key only in server code.
  - Signed URLs only.
  - The forensic service is isolated (§13).
  - Encryption in transit; Supabase at rest.
  - Audit log of who scanned and downloaded what (no content).
- **Logging:** no names, document numbers, dates of birth or text in logs, errors or analytics (rule 10). Sentry scrubbing rules are verified in tests.
- **Legal review before launch:**
  - US FCRA if background-screening firms use results in hiring decisions.
  - EEOC/anti-discrimination: no automated adverse action.
  - State privacy laws (CCPA/CPRA); GDPR/DPDP for non-US users; immigration-document handling.
  - Terms: "not a determination of authenticity; human review required".
- **Anti-misuse:**
  - No features or messaging that teach evasion; findings never say "to avoid detection…".
  - Rate limits deter iterative probing (repeatedly editing and re-scanning the same document). Monitor for it by hash similarity.

## 18. Effort, dependencies and acceptance criteria

At ~10–12 h/week this is **roughly 3–5 months** of part-time work after beta.

| Phase | Deliverables | Effort | Depends on | Acceptance criteria |
|---|---|---|---|---|
| 1 | Metadata, structure, file integrity (Node only); basic findings page | 12–20 h | Beta launched; `runJob`; pricing decision | Runs on the synthetic set; ruleset versioned; no PII in logs; unit + route tests (success, failure refund, 401/402) |
| 2 | Revisions, signatures, comparison; Python service v1 | 20–35 h | Phase 1; hosting approval; licence review | ≥ 95% recall on revision/reference tamper sets; post-sign changes classified correctly on the test CA set |
| 3 | OCR, date/QR/MRZ checks, image anomaly (experimental) | 25–40 h | Phase 2 service; Tesseract/OpenCV sizing | Measured FP/FN per check published internally; experimental badge on image checks |
| 4 | Interactive viewer, PDF report, optional AI summary | 15–25 h | Phases 1–3 | Report has summary, evidence, checks not performed, limitations, watermark; snapshot test |
| 5 | Benchmarking, privacy and security testing, legal review | 30–50 h | Phases 1–4 | Ship gates in §16 met; pen-test of upload/service; retention verified by test; terms approved |
| 6 | Bulk scanning + Business API | 30–50 h | **Stage 2 queue**; Business plan | Per-document charge/refund in batches; signed webhooks; no decision field anywhere |
| — | **Total** | **132–220 h** | | Excludes issuer integrations, external forensic validation and maintenance |

**Before Phase 1 starts:** beta gates passed; BUG-034 pricing resolved; Verify pricing chosen; legal pre-read of §17.

## Unresolved technical risks

1. **False positives harming people.** A wrong "review recommended" on a genuine document can cost someone a job. Mitigation: wording, calibration, human review, published error rates.
2. **Image-forensics reliability** on phone photos and screenshots is weak, and may never reach shippable accuracy for some document types.
3. **Trust lists and revocation:** AATL/EU LOTL access, OCSP availability and cost; many issuers use certificates that aren't publicly trusted.
4. **Malicious or huge PDFs** (decompression bombs, malformed xref) against the forensic service.
5. **Duration limits:** heavy scans exceed Vercel limits, so bulk and image work depend on the Stage 2 worker.
6. **Licensing:** ExifTool (GPL/Artistic), pikepdf (MPL), zbar (LGPL) and PyMuPDF (AGPL) each need review.
7. **Regulatory exposure** (FCRA, anti-discrimination, data protection), depending on who buys and how they use results.
8. **Adversarial probing:** users iterating edits to get a clean result. Detection is heuristic.
9. **Unit economics:** OCR/CV CPU cost per page versus credit pricing (see §15).
