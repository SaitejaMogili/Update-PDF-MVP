/**
 * BUG-047: deleting a Brain workspace removes its documents' files (and so their
 * search index) right away — only the owner's files, only that workspace's.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHarness, USER_A, type Harness } from "./harness";
import { USER_B } from "../db/supabase-shim";

const state = vi.hoisted(() => ({ user: null as null | { id: string }, service: null as unknown }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user: state.user } }) } }),
}));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: () => state.service }));

const WS = "dddddddd-0000-4000-8000-000000000001";
const OTHER_WS = "dddddddd-0000-4000-8000-000000000002";
let h: Harness;

beforeAll(async () => { h = await createHarness(); });
beforeEach(() => {
  state.user = { id: USER_A };
  state.service = h.service;
  h.tables.brain_workspaces = [{ id: WS, user_id: USER_A }, { id: OTHER_WS, user_id: USER_A }];
  h.tables.brain_documents = [
    { id: "d1", workspace_id: WS, user_id: USER_A, file_id: "f1" },
    { id: "d2", workspace_id: WS, user_id: USER_A, file_id: null },
    { id: "d3", workspace_id: OTHER_WS, user_id: USER_A, file_id: "f3" },
  ];
  h.tables.files = [
    { id: "f1", user_id: USER_A, storage_path: `${USER_A}/brain-1.pdf` },
    { id: "f3", user_id: USER_A, storage_path: `${USER_A}/brain-3.pdf` },
    { id: "fB", user_id: USER_B, storage_path: `${USER_B}/x.pdf` },
  ];
});

const del = async (id: string) => (await import("@/app/api/brain/workspaces/[id]/route")).DELETE(
  new Request("http://x", { method: "DELETE" }), { params: Promise.resolve({ id }) });

describe("Brain workspace delete", () => {
  it("removes the workspace and its documents' files; other workspaces and users untouched", async () => {
    const res = await del(WS);
    expect(res.status).toBe(200);
    expect(h.tables.files.map((f) => f.id).sort()).toEqual(["f3", "fB"]);
    expect(h.tables.brain_workspaces.map((w) => w.id)).toEqual([OTHER_WS]);
  });

  it("another user's workspace → 404, nothing deleted", async () => {
    state.user = { id: USER_B };
    const res = await del(WS);
    expect(res.status).toBe(404);
    expect(h.tables.files).toHaveLength(3);
  });

  it("file deletion failure → 500 and the workspace is kept (retry is safe)", async () => {
    // harness: make the files delete fail by swapping in a failing service for that table
    const svc = h.service as { from: (t: string) => unknown };
    state.service = {
      ...svc,
      from: (t: string) => t === "files"
        ? { delete: () => ({ in: () => ({ eq: async () => ({ error: { message: "simulated" } }) }) }) }
        : svc.from(t),
    };
    const res = await del(WS);
    expect(res.status).toBe(500);
    expect(h.tables.brain_workspaces).toHaveLength(2);
  });
});
