// pdf.js ships no types for its worker entry; it is imported only for its side effect
// (registering globalThis.pdfjsWorker so pdf.js can run without a worker file path).
declare module "pdfjs-dist/legacy/build/pdf.worker.mjs";
