// Rebuild the trimmed fonts in src/assets/fonts from the official Noto Sans files.
//
//   1. Download NotoSans-Regular.ttf and NotoSans-Bold.ttf (unhinted, static) from
//      https://github.com/notofonts/notofonts.github.io/tree/main/fonts/NotoSans/unhinted/ttf
//   2. node scripts/build-fonts.mjs <folder-with-downloads>
//
// Why trim here instead of letting pdf-lib subset: pdf-lib's built-in subsetter drops most
// glyphs from Noto Sans (verified 2026-12-22), and embedding the full font adds ~430 KB per
// font to every PDF. HarfBuzz (via subset-font) keeps the selected ranges intact.
// Noto Sans is SIL OFL 1.1 with no Reserved Font Name, so trimmed copies are allowed.
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import subsetFont from "subset-font";

const RANGES = [
  [0x0020, 0x007e], // Basic Latin
  [0x00a0, 0x024f], // Latin-1 Supplement, Latin Extended-A/B
  [0x0300, 0x036f], // Combining diacritics
  [0x0370, 0x03ff], // Greek
  [0x0400, 0x04ff], // Cyrillic
  [0x1e00, 0x1eff], // Latin Extended Additional (Vietnamese etc.)
  [0x2000, 0x206f], // General punctuation (dashes, quotes, bullet, ellipsis)
  [0x20a0, 0x20c0], // Currency symbols (₹ € ₩ ₦ ₱ ₺ …)
  [0x2100, 0x2122], // Letterlike (№ ™ ℅)
];

const text = RANGES.flatMap(([a, b]) => Array.from({ length: b - a + 1 }, (_, i) => String.fromCodePoint(a + i))).join("");

const src = process.argv[2];
if (!src) {
  console.error("usage: node scripts/build-fonts.mjs <folder with NotoSans-Regular.ttf and NotoSans-Bold.ttf>");
  process.exit(1);
}
const out = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, "$1")), "..", "src", "assets", "fonts");

for (const name of ["NotoSans-Regular", "NotoSans-Bold"]) {
  const input = await readFile(path.join(src, `${name}.ttf`));
  const trimmed = await subsetFont(input, text, { targetFormat: "truetype" });
  await writeFile(path.join(out, `${name}-subset.ttf`), trimmed);
  console.log(`${name}: ${input.length} → ${trimmed.length} bytes`);
}
