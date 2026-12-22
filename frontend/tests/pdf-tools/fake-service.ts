/**
 * In-memory stand-in for the Supabase service client, just enough for runFileTool /
 * loadUserPdf. Records every write so tests can check what was stored.
 * (Job rows and credits now go through the JobLifecycle — see fake-lifecycle.ts.)
 */
export function fakeService(opts: {
  files?: Record<string, Record<string, unknown>>;
  uploads?: Record<string, Uint8Array>;
  failUpload?: boolean;
  failFileInsert?: boolean;
  /** Mirror output-file rows somewhere real (e.g. PGlite); returns the new id. */
  onFileInsert?: (row: Record<string, unknown>) => Promise<string>;
} = {}) {
  const writes = {
    files: [] as Record<string, unknown>[],
    uploads: [] as { bucket: string; path: string; bytes: Uint8Array; contentType: string }[],
    /** Output rows deleted because they must not be delivered. */
    deletedFiles: [] as unknown[],
    /** Storage objects taken away for the same reason. */
    discarded: [] as string[],
  };

  const query = (table: string) => {
    const filters: Record<string, unknown> = {};
    let pendingInsert: Record<string, unknown> | null = null;
    let isDelete = false;
    const q = {
      select: () => q,
      eq: (col: string, val: unknown) => { filters[col] = val; return q; },
      insert: (row: Record<string, unknown>) => { pendingInsert = row; return q; },
      delete: () => { isDelete = true; return q; },
      single: async () => {
        if (pendingInsert && table === "files") {
          if (opts.failFileInsert) return { data: null, error: { message: "insert failed" } };
          writes.files.push(pendingInsert);
          const id = opts.onFileInsert ? await opts.onFileInsert(pendingInsert) : "00000000-0000-4000-8000-0000000f11e1";
          return { data: { id }, error: null };
        }
        if (table === "files") {
          const row = opts.files?.[String(filters.id)];
          if (row && row.user_id === filters.user_id) return { data: row, error: null };
          return { data: null, error: { message: "not found" } };
        }
        return { data: null, error: { message: "unexpected" } };
      },
      then: (resolve: (v: unknown) => void) => {
        if (isDelete && table === "files") writes.deletedFiles.push(filters.id);
        resolve({ data: null, error: null });
      },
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
        remove: async (paths: string[]) => {
          writes.discarded.push(...paths);
          return { error: null };
        },
        createSignedUrl: async (path: string) => ({ data: { signedUrl: `https://storage.example/${path}?token=SECRET-SIGNED-TOKEN` }, error: null }),
      }),
    },
  };
  return { service, writes };
}
