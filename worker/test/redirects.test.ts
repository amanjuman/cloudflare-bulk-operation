import { afterEach, describe, expect, it, vi } from "vitest";
import app from "../index";
import { makeEnv, req, SAME_ORIGIN } from "./helpers";

const ZONE = "fedcba9876543210fedcba9876543210";
const RS = "11111111111111111111111111111111";
const RULE = "22222222222222222222222222222222";
const CF = "https://api.cloudflare.com/client/v4";
const TOKEN = { Authorization: "Bearer tok" };
const RULE_BODY = {
  expression: '(http.host eq "a.com")',
  description: "cfbm: whole a.com",
  action: "redirect",
  enabled: true,
  action_parameters: { from_value: { status_code: 301, target_url: { value: "https://b.com/" }, preserve_query_string: true } },
};

function stubFetch(impl?: (url: string, init?: RequestInit) => Response) {
  const fn = vi.fn(async (i: RequestInfo | URL, init?: RequestInit) => (impl ? impl(String(i), init) : Response.json({ success: true, errors: [], messages: [], result: {} })));
  vi.stubGlobal("fetch", fn);
  return fn;
}
const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = TOKEN) =>
  app.fetch(req(path, { method, headers: { ...SAME_ORIGIN, ...headers, "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }), makeEnv());
const call = (f: ReturnType<typeof stubFetch>, i = 0) => {
  const [url, init] = f.mock.calls[i]!;
  return { url: String(url), method: init?.method, body: init?.body === undefined ? undefined : JSON.parse(String(init.body)) };
};

afterEach(() => vi.unstubAllGlobals());

describe("redirect rule writes", () => {
  it("adds a rule to an existing ruleset with a cleaned body", async () => {
    const f = stubFetch();
    expect((await send("POST", `/api/zones/${ZONE}/redirects/${RS}/rules`, { ...RULE_BODY, ref: "x", position: { index: 1 } })).status).toBe(200);
    expect(call(f)).toEqual({ url: `${CF}/zones/${ZONE}/rulesets/${RS}/rules`, method: "POST", body: RULE_BODY });
  });

  it("supports a dynamic target expression", async () => {
    const f = stubFetch();
    const body = { ...RULE_BODY, action_parameters: { from_value: { status_code: 302, target_url: { expression: 'concat("https://b.com", http.request.uri.path)' } } } };
    await send("POST", `/api/zones/${ZONE}/redirects/${RS}/rules`, body);
    expect(call(f).body.action_parameters.from_value).toEqual({ status_code: 302, target_url: { expression: 'concat("https://b.com", http.request.uri.path)' } });
  });

  it("replaces and deletes one rule", async () => {
    let f = stubFetch();
    await send("PATCH", `/api/zones/${ZONE}/redirects/${RS}/rules/${RULE}`, RULE_BODY);
    expect(call(f)).toMatchObject({ url: `${CF}/zones/${ZONE}/rulesets/${RS}/rules/${RULE}`, method: "PATCH" });
    f = stubFetch();
    await send("DELETE", `/api/zones/${ZONE}/redirects/${RS}/rules/${RULE}`);
    expect(call(f)).toEqual({ url: `${CF}/zones/${ZONE}/rulesets/${RS}/rules/${RULE}`, method: "DELETE", body: undefined });
  });

  it("creates the redirect ruleset with the first rule only when none exists", async () => {
    const f = stubFetch((url, init) =>
      init?.method === "GET"
        ? Response.json({ success: false, errors: [{ code: 10003, message: "not found" }], messages: [], result: null }, { status: 404 })
        : Response.json({ success: true, errors: [], messages: [], result: { id: RS } }),
    );
    expect((await send("POST", `/api/zones/${ZONE}/redirects/init`, RULE_BODY)).status).toBe(200);
    expect(call(f, 0)).toMatchObject({ url: `${CF}/zones/${ZONE}/rulesets/phases/http_request_dynamic_redirect/entrypoint`, method: "GET" });
    expect(call(f, 1)).toEqual({ url: `${CF}/zones/${ZONE}/rulesets/phases/http_request_dynamic_redirect/entrypoint`, method: "PUT", body: { rules: [RULE_BODY] } });
  });

  it("refuses to create the ruleset when one already exists, so existing rules are never overwritten", async () => {
    const f = stubFetch(() => Response.json({ success: true, errors: [], messages: [], result: { id: RS, rules: [{}] } }));
    const res = await send("POST", `/api/zones/${ZONE}/redirects/init`, RULE_BODY);
    expect(res.status).toBe(409);
    expect(f).toHaveBeenCalledTimes(1);
  });

  it.each([
    [{ ...RULE_BODY, action: "block" }],
    [{ ...RULE_BODY, expression: "" }],
    [{ ...RULE_BODY, action_parameters: { from_value: { status_code: 200, target_url: { value: "https://b.com" } } } }],
    [{ ...RULE_BODY, action_parameters: { from_value: { status_code: 301, target_url: { value: "javascript:alert(1)" } } } }],
    [{ ...RULE_BODY, action_parameters: { from_value: { status_code: 301, target_url: {} } } }],
    [{ ...RULE_BODY, action_parameters: { from_value: { status_code: 301, target_url: { expression: 'concat("javascript:x", http.request.uri.path)' } } } }],
    [{ ...RULE_BODY, action_parameters: { from_value: { status_code: 301, target_url: { expression: "http.request.full_uri" } } } }],
  ])("rejects an invalid rule %#", async (body) => {
    const f = stubFetch();
    expect((await send("POST", `/api/zones/${ZONE}/redirects/${RS}/rules`, body)).status).toBe(400);
    expect(f).not.toHaveBeenCalled();
  });

  it("rejects malformed ids and missing credentials", async () => {
    const f = stubFetch();
    expect((await send("DELETE", `/api/zones/${ZONE}/redirects/bad/rules/${RULE}`)).status).toBe(400);
    expect((await send("DELETE", `/api/zones/${ZONE}/redirects/${RS}/rules/bad`)).status).toBe(400);
    expect((await send("DELETE", `/api/zones/${ZONE}/redirects/${RS}/rules/${RULE}`, undefined, {})).status).toBe(401);
    expect(f).not.toHaveBeenCalled();
  });
});
