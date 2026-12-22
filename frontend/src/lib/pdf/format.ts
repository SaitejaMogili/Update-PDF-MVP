import { DocumentInputError } from "./text";

/** Currencies offered in the invoice, salary-slip and cheque forms. */
export const CURRENCIES = {
  USD: { symbol: "$", locale: "en-US", dateOrder: "MDY" },
  CAD: { symbol: "CA$", locale: "en-CA", dateOrder: "MDY" },
  AUD: { symbol: "A$", locale: "en-AU", dateOrder: "DMY" },
  EUR: { symbol: "€", locale: "en-IE", dateOrder: "DMY" },
  GBP: { symbol: "£", locale: "en-GB", dateOrder: "DMY" },
  INR: { symbol: "₹", locale: "en-IN", dateOrder: "DMY" },
} as const;
export type CurrencyCode = keyof typeof CURRENCIES;

export function isCurrencyCode(code: unknown): code is CurrencyCode {
  return typeof code === "string" && Object.prototype.hasOwnProperty.call(CURRENCIES, code);
}

/** "1,234.56" — or Indian grouping "12,34,567.00" for INR. Negative → "-1,234.56". */
export function formatNumber(cents: number, currency: string): string {
  const locale = isCurrencyCode(currency) ? CURRENCIES[currency].locale : "en-US";
  return (cents / 100).toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/**
 * "$1,234.56", "₹12,34,567.00", "€1,234.56". Unknown codes fall back to "XYZ 1,234.56".
 * `space` puts a space after the symbol (used on cheques: "$ 1,234.56").
 */
export function formatMoney(cents: number, currency: string, opts: { space?: boolean; symbol?: string } = {}): string {
  const sym = opts.symbol ?? (isCurrencyCode(currency) ? CURRENCIES[currency].symbol : `${currency} `);
  const sep = opts.space && !sym.endsWith(" ") ? " " : "";
  const sign = cents < 0 ? "-" : "";
  return `${sign}${sym}${sep}${formatNumber(Math.abs(cents), currency)}`;
}

/** Validate a YYYY-MM-DD date (real calendar day) and format it as MM/DD/YYYY or DD/MM/YYYY. */
export function formatDate(iso: string, order: "MDY" | "DMY" = "MDY", label = "Date"): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso ?? "").trim());
  if (!m) throw new DocumentInputError(`${label} must be in YYYY-MM-DD format`);
  const [, y, mo, d] = m;
  const dt = new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d)));
  if (dt.getUTCFullYear() !== Number(y) || dt.getUTCMonth() !== Number(mo) - 1 || dt.getUTCDate() !== Number(d)) {
    throw new DocumentInputError(`${label} is not a valid calendar date`);
  }
  return order === "MDY" ? `${mo}/${d}/${y}` : `${d}/${mo}/${y}`;
}

/** Like formatDate, but returns the original text for non-ISO input (free-form template fields). */
export function formatDateLoose(value: string, order: "MDY" | "DMY" = "MDY"): string {
  try {
    return formatDate(value, order);
  } catch {
    return value;
  }
}

/** Date order for a currency's usual region (US/Canada → MDY, others → DMY). */
export function dateOrderFor(currency: string): "MDY" | "DMY" {
  return isCurrencyCode(currency) ? CURRENCIES[currency].dateOrder : "MDY";
}
