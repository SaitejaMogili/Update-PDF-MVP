/**
 * Business details used by the Privacy Policy and Terms of Service.
 *
 * The null values are facts only the founder can supply. While any of them is
 * null, or `reviewed` is false, both pages show a visible "draft" notice.
 * Fill these in and have the pages reviewed by a lawyer before launch
 * (docs/LAUNCH_CHECKLIST.md).
 */
export type LegalDetails = {
  serviceName: string;
  website: string;
  operator: string | null;
  address: string | null;
  contactEmail: string | null;
  governingLaw: string | null;
  minimumAge: number;
  effectiveDate: string;
  reviewed: boolean;
};

export const LEGAL: LegalDetails = {
  serviceName: "UpdatePDF",
  website: "updatepdf.com",
  /** Registered legal entity or sole proprietor that operates the service, e.g. "Example LLC". */
  operator: null,
  /** Postal address of the operator (required for many privacy laws). */
  address: null,
  /** A monitored inbox for privacy and legal requests. */
  contactEmail: null,
  /** Law and courts that govern the Terms, e.g. "the State of Delaware, USA". */
  governingLaw: null,
  /** Minimum age to use the service. */
  minimumAge: 16,
  /** Date the current versions take effect (YYYY-MM-DD). Update on every material change. */
  effectiveDate: "2026-12-23",
  /** Set to true once a lawyer has reviewed both pages. */
  reviewed: false,
};

/** True while the pages still need founder details or legal review. */
export function legalIsDraft(l: LegalDetails = LEGAL): boolean {
  return !l.reviewed || !l.operator || !l.address || !l.contactEmail || !l.governingLaw;
}

/** Placeholder shown for a missing value, so gaps are obvious in the draft. */
export function orTbd(value: string | null): string {
  return value ?? "[to be confirmed]";
}

export function effectiveDateLabel(l: LegalDetails = LEGAL): string {
  return new Date(`${l.effectiveDate}T00:00:00Z`).toLocaleDateString("en-US", {
    year: "numeric", month: "long", day: "numeric", timeZone: "UTC",
  });
}
