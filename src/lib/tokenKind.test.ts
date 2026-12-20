import { afterEach, describe, expect, it, vi } from "vitest";
import { detectTokenKind, tokenEditUrl } from "./tokenKind";
import { ACCOUNT_TOKEN_TEMPLATE_URL, USER_TOKEN_TEMPLATE_URL } from "../permissions";

const A1 = { id: "0123456789abcdef0123456789abcdef", name: "One", type: "standard" };
const A2 = { id: "fedcba9876543210fedcba9876543210", name: "Two", type: "standard" };
const token = { kind: "token" as const, token: "tok" };
const ok = () => Response.json({ success: true, errors: [], messages: [], result: { id: "t", status: "active" } });
const invalid = () => Response.json({ success: false, errors: [{ code: 1000, message: "Invalid API Token" }], messages: [], result: null }, { status: 401 });

function stub(okPaths: string[]) {
  const fn = vi.fn(async (input: RequestInfo | URL) => (okPaths.includes(String(input)) ? ok() : invalid()));
  vi.stubGlobal("fetch", fn);
  return fn;
}
afterEach(() => vi.unstubAllGlobals());

describe("detectTokenKind", () => {
  it("recognises a user token with one call", async () => {
    const f = stub(["/api/token/verify"]);
    expect(await detectTokenKind(token, [A1, A2])).toEqual({ kind: "user" });
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("recognises an account token and which account owns it", async () => {
    stub([`/api/accounts/${A2.id}/token/verify`]);
    expect(await detectTokenKind(token, [A1, A2])).toEqual({ kind: "account", accountId: A2.id, accountName: "Two" });
  });

  it("makes no call for e-mail + Global API key", async () => {
    const f = stub([]);
    expect(await detectTokenKind({ kind: "key", email: "a@b.c", key: "k" }, [A1])).toEqual({ kind: "global-key" });
    expect(f).not.toHaveBeenCalled();
  });

  it("says unknown when neither check accepts it", async () => {
    stub([]);
    expect(await detectTokenKind(token, [A1])).toEqual({ kind: "unknown" });
  });
});

describe("tokenEditUrl", () => {
  it("points user tokens to the profile page and account tokens to that account's page", () => {
    expect(tokenEditUrl({ kind: "user" })).toBe("https://dash.cloudflare.com/profile/api-tokens");
    expect(tokenEditUrl({ kind: "account", accountId: A1.id, accountName: "One" })).toBe(`https://dash.cloudflare.com/${A1.id}/api-tokens`);
    expect(tokenEditUrl({ kind: "global-key" })).toBe("https://dash.cloudflare.com/profile/api-tokens");
  });
});

describe("token templates", () => {
  const perms = (url: string) => JSON.parse(new URL(url).searchParams.get("permissionGroupKeys")!);

  it("user template covers all accounts and zones with the needed permissions", () => {
    const u = new URL(USER_TOKEN_TEMPLATE_URL);
    expect(u.origin + u.pathname).toBe("https://dash.cloudflare.com/profile/api-tokens");
    expect(u.searchParams.get("accountId")).toBe("*");
    expect(u.searchParams.get("zoneId")).toBe("all");
    expect(u.searchParams.get("name")).toBe("CF Bulk Manager");
    expect(perms(USER_TOKEN_TEMPLATE_URL)).toEqual(
      expect.arrayContaining([
        { key: "account_settings", type: "read" },
        { key: "zone", type: "edit" },
        { key: "dns", type: "edit" },
        { key: "zone_settings", type: "edit" },
      ]),
    );
  });

  it("account template uses exact permission group IDs", () => {
    const u = new URL(ACCOUNT_TOKEN_TEMPLATE_URL);
    expect(u.searchParams.get("to")).toBe("/:account/api-tokens");
    expect(perms(ACCOUNT_TOKEN_TEMPLATE_URL).map((p: { key: string }) => p.key).sort()).toEqual(
      [
        "c1fde68c7bcc44588cbb6ddbc16d6480",
        "e6d2666161e84845a636613608cee8d5",
        "4755a26eedb94da69e1066d98aa820be",
        "74e1036f577a48528b78d2413b40538d",
        "3030687196b94b638145a3953da2b699",
        "5df633d6b41c42bcaf5b4a62b9d14b64",
      ].sort(),
    );
  });
});
