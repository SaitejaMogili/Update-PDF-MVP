/**
 * BUG-050: an account can't be deleted while its Stripe subscription can still charge.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { subscriptionStillBills, ACTIVE_SUBSCRIPTION_MESSAGE, SUBSCRIPTION_CHECK_FAILED_MESSAGE } from "@/lib/billing/deletion-guard";

const USER = "11111111-1111-4111-8111-111111111111";

const state = vi.hoisted(() => ({
  subs: [] as { status: string; cancel_at_period_end: boolean | null }[],
  subError: null as null | { message: string },
  deleted: [] as string[],
  signedOut: false,
  queriedUser: null as string | null,
}));

vi.mock("next/navigation", () => ({
  redirect: (url: string) => { throw Object.assign(new Error("NEXT_REDIRECT"), { url }); },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: {
      getUser: async () => ({ data: { user: { id: USER } } }),
      signOut: async () => { state.signedOut = true; },
    },
  }),
}));
vi.mock("@/lib/supabase/service", () => ({
  createServiceClient: () => ({
    from: (table: string) => {
      expect(table).toBe("subscriptions");
      return {
        select: () => ({
          eq: async (_col: string, id: string) => {
            state.queriedUser = id;
            return { data: state.subError ? null : state.subs, error: state.subError };
          },
        }),
      };
    },
    auth: { admin: { deleteUser: async (id: string) => { state.deleted.push(id); return { error: null }; } } },
  }),
}));

async function del(confirmation = "DELETE") {
  const { deleteAccount } = await import("@/app/actions/settings");
  const fd = new FormData();
  fd.set("confirmation", confirmation);
  try {
    return await deleteAccount(null, fd);
  } catch (e) {
    if ((e as Error).message === "NEXT_REDIRECT") return { redirected: (e as { url: string }).url };
    throw e;
  }
}

beforeEach(() => {
  state.subs = [];
  state.subError = null;
  state.deleted = [];
  state.signedOut = false;
  state.queriedUser = null;
});

describe("subscriptionStillBills", () => {
  it.each(["active", "trialing", "past_due", "unpaid", "incomplete"])("%s → blocks", (status) => {
    expect(subscriptionStillBills({ status, cancel_at_period_end: false })).toBe(true);
    expect(subscriptionStillBills({ status, cancel_at_period_end: null })).toBe(true);
  });

  it.each(["canceled", "incomplete_expired", "paused"])("%s → doesn't block", (status) => {
    expect(subscriptionStillBills({ status, cancel_at_period_end: false })).toBe(false);
  });

  it("set to cancel at period end → doesn't block (it won't renew)", () => {
    expect(subscriptionStillBills({ status: "active", cancel_at_period_end: true })).toBe(false);
  });
});

describe("deleteAccount", () => {
  it("active subscription → refused with instructions, nothing deleted", async () => {
    state.subs = [{ status: "active", cancel_at_period_end: false }];
    expect(await del()).toEqual({ error: ACTIVE_SUBSCRIPTION_MESSAGE });
    expect(state.deleted).toEqual([]);
    expect(state.signedOut).toBe(false);
    expect(state.queriedUser).toBe(USER);
  });

  it("past_due subscription → refused (Stripe is still retrying the charge)", async () => {
    state.subs = [{ status: "past_due", cancel_at_period_end: false }];
    expect(await del()).toEqual({ error: ACTIVE_SUBSCRIPTION_MESSAGE });
    expect(state.deleted).toEqual([]);
  });

  it("subscription check fails → refused (fail closed)", async () => {
    state.subError = { message: "db down" };
    expect(await del()).toEqual({ error: SUBSCRIPTION_CHECK_FAILED_MESSAGE });
    expect(state.deleted).toEqual([]);
  });

  it("no subscription → deleted, signed out, redirected to login", async () => {
    expect(await del()).toEqual({ redirected: "/login" });
    expect(state.deleted).toEqual([USER]);
    expect(state.signedOut).toBe(true);
  });

  it("canceled, or cancelling at period end → deleted", async () => {
    state.subs = [{ status: "canceled", cancel_at_period_end: false }];
    expect(await del()).toEqual({ redirected: "/login" });
    state.subs = [{ status: "active", cancel_at_period_end: true }];
    expect(await del()).toEqual({ redirected: "/login" });
    expect(state.deleted).toEqual([USER, USER]);
  });

  it("wrong confirmation → refused before any check", async () => {
    expect(await del("delete")).toEqual({ error: "Type DELETE in capitals to confirm" });
    expect(state.queriedUser).toBeNull();
    expect(state.deleted).toEqual([]);
  });
});
