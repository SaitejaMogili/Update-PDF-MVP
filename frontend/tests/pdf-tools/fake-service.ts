/**
 * In-memory stand-in for the Supabase service client, just enough for runFileTool /
 * loadUserPdf. Records every write so tests can check what was stored.
 */
export function fakeService(opts: {
  files?: Record<string, Record<string, unknown>>;
  uploads?: Record<string, Uint8Array>;
  failJobInsert?: boolean;
  failUpload?: boolean;
  failFileInsert?: boolean;
} = {}) {
  const writes = {
    jobs: [] as Record<string, unknown>[],
    jobUpdates: [] as Record<string, unknown>[],
    files: [] as Record<string, unknown>[],
    uploads: [] as { bucket: string; path: string; bytes: Uint8Array; contentType: string }[],
  };

  const query = (table: string) => {
    const filters: Record<string, unknown> = {};
    let pendingInsert: Record<string, unknown> | null = null;
    const q = {
      select: () => q,
      eq: (col: string, val: unknown) => { filters[col] = val; return q; },
      insert: (row: Record<string, unknown>) => { pendingInsert = row; return q; },
      update: (row: Record<string, unknown>) => { writes.jobUpdates.push(row); return q; },
      single: async () => {
        if (pendingInsert) {
          if (table === "tool_jobs") {
            if (opts.failJobInsert) return { data: null, error: { message: "insert failed" } };
            writes.jobs.push(pendingInsert);
            return { data: { id: "00000000-0000-4000-8000-00000000j0b1" }, error: null };
          }
          if (table === "files") {
            if (opts.failFileInsert) return { data: null, error: { message: "insert failed" } };
            writes.files.push(pendingInsert);
            return { data: { id: "00000000-0000-4000-8000-0000000f11e1" }, error: null };
          }
        }
        if (table === "files") {
          const row = opts.files?.[String(filters.id)];
          if (row && row.user_id === filters.user_id) return { data: row, error: null };
          return { data: null, error: { message: "not found" } };
        }
        return { data: null, error: { message: "unexpected" } };
      },
      then: (resolve: (v: unknown) => void) => resolve({ data: null, error: null }),
    };
    return q;
  };

  const service = {
    from: query,
    storage: {
      from: (bucket: string) => ({
        upload: async (path: string, b: Uint8Array, o: { contentType: string }) => {
          if (opts.failUpload) return { error: { message: "upload failed" } };
          writes.uploads.push({ bucket, path, bytes: b, contentType: o.contentType });
          return { error: null };
        },
        download: async (path: string) => {
          const b = opts.uploads?.[path];
          return b ? { data: new Blob([Buffer.from(b)]), error: null } : { data: null, error: { message: "missing" } };
        },
        createSignedUrl: async (path: string) => ({ data: { signedUrl: `https://storage.example/${path}?token=SECRET-SIGNED-TOKEN` }, error: null }),
      }),
    },
  };
  return { service, writes };
}
