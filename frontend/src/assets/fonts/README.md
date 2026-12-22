# Bundled document fonts

| File | Font | License | Source |
|---|---|---|---|
| `NotoSans-Regular-subset.ttf`, `NotoSans-Bold-subset.ttf` | Noto Sans (static, unhinted), trimmed | SIL Open Font License 1.1 — `LICENSE-NotoSans-OFL.txt` | Official Noto project: `github.com/notofonts/notofonts.github.io` → `fonts/NotoSans/unhinted/ttf/` (downloaded 2026-12-22). License from `github.com/notofonts/latin-greek-cyrillic/OFL.txt` |

**License check (2026-12-22):** OFL 1.1 allows commercial use, bundling with software,
redistribution and embedding in PDFs. The Noto license names **no Reserved Font Name**, so
trimmed (modified) copies may keep the name. The license file must stay next to the fonts.
The fonts may not be sold on their own.

**Why trimmed:** the full files are ~431 KB each and pdf-lib's own subsetter drops most
glyphs from the original Noto files. After trimming with HarfBuzz (`scripts/build-fonts.mjs`,
dev dependency `subset-font`), pdf-lib subsetting works and each PDF only carries the
glyphs it uses (a typical invoice is ~11 KB).

**Covered:** Latin (incl. accents, Vietnamese), Greek, Cyrillic, punctuation, and currency
symbols ₹ $ € £ ¥ ₩ ₦ ₱ ₺ ₽ ¢ plus № ™ ©.

**Not covered — rejected with a clear error:** Hindi/Devanagari, Telugu and other Indic
scripts, Arabic, Hebrew, CJK, emoji. Evaluated 2026-12-22 with the official Noto Sans
Devanagari and Noto Sans Telugu fonts: pdf-lib + @pdf-lib/fontkit **cannot shape Indic
scripts correctly** (vowel signs in the wrong position, conjuncts not formed, mark
positioning ignored, and the shaping code crashes without a runtime polyfill). Supporting
them needs a different text-shaping pipeline (e.g. HarfBuzz shaping before drawing, or a
browser-based renderer) — see BUG-031.

To rebuild: download the two official TTFs, then `node scripts/build-fonts.mjs <folder>`.
Server code reads the files at runtime (`src/lib/pdf/fonts.ts`); `next.config.ts` lists
them in `outputFileTracingIncludes` so they are deployed with the PDF routes.
