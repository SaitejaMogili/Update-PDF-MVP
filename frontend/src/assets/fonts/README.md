# Bundled fonts

| File | Font | License | Source |
|---|---|---|---|
| `LiberationSans-Regular.ttf`, `LiberationSans-Bold.ttf` | Liberation Sans 2.x | SIL Open Font License 1.1 (`LICENSE-LiberationSans-OFL.txt`) | Copied from the `pdfjs-dist` npm package (`standard_fonts/`) |

The OFL allows bundling and embedding these fonts in generated PDFs, including commercial use.
The license file must stay next to the fonts. "Liberation" is a Reserved Font Name:
do not modify the font files and redistribute them under that name.

Coverage: Latin (incl. accents), Greek, Cyrillic, $ € £ ¥ ¢.
**Not covered:** ₹ (Indian Rupee sign), Devanagari, Telugu and other Indic scripts, MICR E-13B symbols.
Text containing unsupported characters is rejected with a clear error instead of crashing.
To add ₹ / Indic scripts later, bundle an OFL font such as Noto Sans (needs approval to download).

Server code reads these files at runtime (`src/lib/pdf/fonts.ts`); `next.config.ts` lists them in
`outputFileTracingIncludes` so they are deployed with the API routes.
