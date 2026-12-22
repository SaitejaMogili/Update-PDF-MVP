/** A finished tool output, ready to store. `filename` is what the user downloads. */
export interface ToolOutput {
  bytes: Uint8Array;
  filename: string;
  mimeType: string;
  /** File extension used for the storage path (no dot). */
  extension: string;
}

/** "Quarterly Report.PDF" → "Quarterly Report" (falls back to "document"). */
export function baseNameOf(filename: string): string {
  const base = filename.replace(/\.pdf$/i, "").trim();
  return base || "document";
}
