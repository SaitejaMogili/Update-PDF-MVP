/**
 * UpdatePDF document engine — one place for fonts, Unicode checks, text wrapping,
 * pagination, money/date formatting and saving. Used by cheques, invoices and templates;
 * new document generators should build on this instead of calling pdf-lib fonts directly.
 */
export { createDocument, saveDocument, drawFooters, Flow, MAX_PAGES, MAX_FIELD_CHARS } from "./document";
export type { EngineDocument, FlowOptions, ParagraphStyle } from "./document";
export type { DocumentFonts } from "./fonts";
export {
  DocumentInputError, normalizeText, unsupportedChars, assertPrintable,
  fitFontSize, wrapLines, wrapWithin,
} from "./text";
export {
  CURRENCIES, isCurrencyCode, formatMoney, formatNumber, formatDate, formatDateLoose, dateOrderFor,
} from "./format";
export type { CurrencyCode } from "./format";
