/**
 * Synthetic test documents — generated in code, no customer data.
 */
import { deflateSync, crc32 as zlibCrc32 } from "node:zlib";
import { PDFDocument, PDFName, PDFString, StandardFonts } from "pdf-lib";

/** A text PDF with one page per entry; "\n" starts a new line. */
export async function textPdf(pages: string[]): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const content of pages) {
    const page = doc.addPage([612, 792]);
    content.split("\n").forEach((line, i) => page.drawText(line, { x: 72, y: 720 - i * 18, size: 12, font }));
  }
  return doc.save();
}

/** A page with only a filled rectangle — like a scan with no text layer. */
export async function imageOnlyPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]).drawRectangle({ x: 72, y: 72, width: 300, height: 400 });
  return doc.save();
}

/** A form with a text field and a checkbox on page 1, and a text field on page 2. */
export async function formPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const p1 = doc.addPage([612, 792]);
  const p2 = doc.addPage([612, 792]);
  const form = doc.getForm();
  form.createTextField("full_name").addToPage(p1, { x: 72, y: 700, width: 200, height: 20 });
  form.createCheckBox("agree").addToPage(p1, { x: 72, y: 650, width: 14, height: 14 });
  form.createTextField("city").addToPage(p2, { x: 72, y: 700, width: 200, height: 20 });
  return doc.save();
}

/** A PDF whose trailer says it is encrypted (standard handler, unknown password). */
export async function encryptedPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  const ctx = doc.context;
  const encrypt = ctx.obj({
    Filter: "Standard",
    V: 1,
    R: 2,
    O: PDFString.of("x".repeat(32)),
    U: PDFString.of("y".repeat(32)),
    P: -44,
  });
  ctx.trailerInfo.Encrypt = ctx.register(encrypt);
  ctx.trailerInfo.ID = ctx.obj([PDFString.of("0123456789abcdef"), PDFString.of("0123456789abcdef")]);
  void PDFName;
  return doc.save({ useObjectStreams: false });
}

/** A real (decodable) 2×2 PNG with a per-page colour byte, so pages are distinguishable. */
export function png(seed: number): Uint8Array {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(zlibCrc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(2, 0); ihdr.writeUInt32BE(2, 4); ihdr[8] = 8; ihdr[9] = 2; // 8-bit RGB
  const row = Buffer.from([0, seed & 255, 0, 0, seed & 255, 0, 0]);
  const raw = Buffer.concat([row, row]);
  return new Uint8Array(Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0)),
  ]));
}

/** JPEG-shaped bytes (SOI … EOI) with a seed so pages differ. */
export function jpg(seed: number): Uint8Array {
  return new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, seed & 255, 0xff, 0xd9]);
}

/** Independent ZIP reader for tests: returns entries and checks CRCs with zlib. */
export function readZip(bytes: Uint8Array): { name: string; data: Uint8Array }[] {
  const buf = Buffer.from(bytes);
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) throw new Error("no end of central directory");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out: { name: string; data: Uint8Array }[] = [];
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error("bad central header");
    const crc = buf.readUInt32LE(p + 16);
    const size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString("utf8");
    if (buf.readUInt32LE(local) !== 0x04034b50) throw new Error("bad local header");
    const dataStart = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = new Uint8Array(buf.subarray(dataStart, dataStart + size));
    if ((zlibCrc32(data) >>> 0) !== crc) throw new Error(`CRC mismatch for ${name}`);
    out.push({ name, data });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}
