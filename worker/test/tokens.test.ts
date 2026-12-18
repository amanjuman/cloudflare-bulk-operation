import { afterEach, describe, expect, it, vi } from "vitest";
import app from "../index";
import { makeEnv, req, SAME_ORIGIN } from "./helpers";

const ACC = "0123456789abcdef0123456789abcdef";
const CF = "https://api.cloudflare.com/client/v4";
const TOKEN = { Authorization: "Bearer tok" };

function stubFetch() {
  const fn = vi.fn(async (_i: RequestInfo | URL, _init?: RequestInit) =>
    Response.json({ success: true, errors: [], messages: [], result: { id: "t1", status: "active" } }),
  );
  vi.stubGlobal("fetch", fn);
  return fn;
}
const call = (path: string, headers: Record<string, string> = TOKEN) =>
  app.fetch(req(path, { headers: { ...SAME_ORIGIN, ...headers } }), makeEnv());

afterEach(() => vi.unstubAllGlobals());

describe("token type checks", () => {
  it.each([
    ["/api/token/verify", `${CF}/user/tokens/verify`],
    [`/api/accounts/${ACC}/token/verify`, `${CF}/accounts/${ACC}/tokens/verify`],
  ])("%s makes one GET to %s", async (path, upstream) => {
    const f = stubFetch();
    expect((await call(path)).status).toBe(200);
    expect(f).toHaveBeenCalledTimes(1);
    expect(String(f.mock.calls[0]![0])).toBe(upstream);
    expect(f.mock.calls[0]![1]?.method).toBe("GET");
  });

  it("rejects a malformed account id without calling Cloudflare", async () => {
    const f = stubFetch();
    expect((await call("/api/accounts/nope/token/verify")).status).toBe(400);
    expect(f).not.toHaveBeenCalled();
  });

  it("requires credentials", async () => {
    const f = stubFetch();
    expect((await call("/api/token/verify", {})).status).toBe(401);
    expect((await call(`/api/accounts/${ACC}/token/verify`, {})).status).toBe(401);
    expect(f).not.toHaveBeenCalled();
  });
});
