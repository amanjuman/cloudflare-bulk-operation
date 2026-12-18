import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { activityStore, activityToCsv, clearActivity } from "./activity";
import { apiFetch, ApiError, listAllAccounts } from "./api";
import { callsInWindow, resetUsage } from "./usage";

const jsonRes = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const ok = (result: unknown, result_info?: unknown) => jsonRes({ success: true, errors: [], messages: [], result, result_info });

function stubFetch(impl: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>) {
  const fn = vi.fn(impl);
  vi.stubGlobal("fetch", fn);
  return fn;
}

beforeEach(() => {
  clearActivity();
  resetUsage();
  sessionStorage.clear();
  localStorage.clear();
});
afterEach(() => vi.unstubAllGlobals());

describe("apiFetch", () => {
  it("sends the credentials, logs the call and counts it", async () => {
    const f = stubFetch(async () => ok([{ id: "a1", name: "Main", type: "standard" }]));
    const out = await apiFetch("GET", "/api/accounts?page=1", { credentials: { kind: "token", token: "tok" } });
    expect(out.result).toEqual([{ id: "a1", name: "Main", type: "standard" }]);
    const [url, init] = f.mock.calls[0]!;
    expect(url).toBe("/api/accounts?page=1");
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer tok");
    const [e] = activityStore.get();
    expect(e).toMatchObject({ method: "GET", path: "/api/accounts?page=1", status: 200, ok: true });
    expect(callsInWindow()).toBe(1);
  });

  it("sends e-mail and key headers for global-key credentials", async () => {
    const f = stubFetch(async () => ok([]));
    await apiFetch("GET", "/api/accounts", { credentials: { kind: "key", email: "me@x.y", key: "K" } });
    const h = new Headers(f.mock.calls[0]![1]?.headers);
    expect(h.get("x-auth-email")).toBe("me@x.y");
    expect(h.get("x-auth-key")).toBe("K");
    expect(h.has("authorization")).toBe(false);
  });

  it("throws ApiError with Cloudflare's code and message", async () => {
    stubFetch(async () => jsonRes({ success: false, errors: [{ code: 9109, message: "Invalid access token" }], messages: [], result: null }, 403));
    const err = await apiFetch("GET", "/api/accounts", { credentials: { kind: "token", token: "t" } }).catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 403, code: 9109, cloudflareMessage: "Invalid access token" });
    expect(activityStore.get()[0]).toMatchObject({ ok: false, status: 403, error: "Invalid access token" });
  });

  it("includes Cloudflare's error_chain detail in the message", async () => {
    stubFetch(async () =>
      jsonRes({ success: false, errors: [{ code: 6003, message: "Invalid request headers", error_chain: [{ code: 6111, message: "Invalid format for Authorization header" }] }], messages: [], result: null }, 400),
    );
    const err = await apiFetch("GET", "/api/accounts", { credentials: { kind: "token", token: "t" } }).catch((e) => e);
    expect(err).toMatchObject({ status: 400, code: 6003, cloudflareMessage: "Invalid request headers: Invalid format for Authorization header" });
  });

  it("refuses credentials with characters a header cannot carry, without calling the server", async () => {
    const f = stubFetch(async () => ok([]));
    const err = await apiFetch("GET", "/api/accounts", { credentials: { kind: "token", token: "abc\u200Bdef" } }).catch((e) => e);
    expect(err).toMatchObject({ status: 0, code: "invalid_characters" });
    expect(f).not.toHaveBeenCalled();
  });

  it("throws ApiError for a non-JSON answer", async () => {
    stubFetch(async () => new Response("<html>", { status: 500 }));
    const err = await apiFetch("GET", "/api/accounts", { credentials: { kind: "token", token: "t" } }).catch((e) => e);
    expect(err).toMatchObject({ status: 500, code: "invalid_response" });
    expect(activityStore.get()[0]!.ok).toBe(false);
  });

  it("throws ApiError with status 0 when the network fails", async () => {
    stubFetch(async () => {
      throw new TypeError("Failed to fetch");
    });
    const err = await apiFetch("GET", "/api/accounts", { credentials: { kind: "token", token: "t" } }).catch((e) => e);
    expect(err).toMatchObject({ status: 0, code: "network" });
    expect(activityStore.get()[0]).toMatchObject({ status: null, ok: false });
  });

  it("uses stored credentials when none are passed", async () => {
    sessionStorage.setItem("cfbm.credentials", JSON.stringify({ kind: "token", token: "stored" }));
    const f = stubFetch(async () => ok([]));
    await apiFetch("GET", "/api/accounts");
    expect(new Headers(f.mock.calls[0]![1]?.headers).get("authorization")).toBe("Bearer stored");
  });

  it("never puts credentials in the activity log or its download", async () => {
    stubFetch(async () => jsonRes({ success: false, errors: [{ code: 1, message: "nope" }], messages: [], result: null }, 400));
    await apiFetch("GET", "/api/accounts", { credentials: { kind: "token", token: "SECRET123" } }).catch(() => {});
    await apiFetch("GET", "/api/accounts", { credentials: { kind: "key", email: "me@x.y", key: "KEY456" } }).catch(() => {});
    const dump = JSON.stringify(activityStore.get()) + activityToCsv(activityStore.get());
    for (const secret of ["SECRET123", "KEY456", "me@x.y"]) expect(dump).not.toContain(secret);
  });
});

describe("listAllAccounts", () => {
  it("loads every page", async () => {
    const all = Array.from({ length: 120 }, (_, i) => ({ id: `a${i}`, name: `Acc ${i}`, type: "standard" }));
    const f = stubFetch(async (input) => {
      const page = Number(new URL(String(input), "https://app.test").searchParams.get("page"));
      return ok(all.slice((page - 1) * 50, page * 50), { page, per_page: 50, count: 50, total_count: 120 });
    });
    const got = await listAllAccounts({ kind: "token", token: "t" });
    expect(f.mock.calls.map((c) => c[0])).toEqual(["/api/accounts?page=1", "/api/accounts?page=2", "/api/accounts?page=3"]);
    expect(got.map((a) => a.id)).toEqual(all.map((a) => a.id));
  });

  it("stops on a short page when total_count is missing", async () => {
    const f = stubFetch(async () => ok([{ id: "a1", name: "Main", type: "standard" }]));
    expect(await listAllAccounts({ kind: "token", token: "t" })).toHaveLength(1);
    expect(f).toHaveBeenCalledTimes(1);
  });
});
