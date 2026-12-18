import { describe, expect, it } from "vitest";
import { buildRule, copyRuleTo, hostsFor, hostsFromExpression, planRedirects, sameSource, type ExistingRule, type Spec } from "./redirects";
import type { DnsRecord } from "./dns";

const Z = { id: "z1", name: "a.com" };
const whole: Spec = { kind: "whole", target: "https://new.example/@", status: 301, keepPath: true, includeWww: true };

describe("buildRule", () => {
  it("redirects the whole domain, keeping the path, with @ as the domain", () => {
    expect(buildRule(whole, "a.com")).toEqual({
      expression: '(http.host eq "a.com" or http.host eq "www.a.com")',
      description: "cfbm: whole domain a.com",
      action: "redirect",
      enabled: true,
      action_parameters: { from_value: { status_code: 301, target_url: { expression: 'concat("https://new.example/a.com", http.request.uri.path)' }, preserve_query_string: true } },
    });
  });

  it("uses a fixed target when the path is not kept", () => {
    const r = buildRule({ ...whole, keepPath: false, includeWww: false, status: 302 }, "a.com");
    expect(r.expression).toBe('(http.host eq "a.com")');
    expect(r.action_parameters.from_value).toEqual({ status_code: 302, target_url: { value: "https://new.example/a.com" }, preserve_query_string: false });
  });

  it("www to root and root to www", () => {
    expect(buildRule({ kind: "wwwToRoot", status: 301 }, "a.com")).toMatchObject({
      expression: '(http.host eq "www.a.com")',
      action_parameters: { from_value: { target_url: { expression: 'concat("https://a.com", http.request.uri.path)' }, preserve_query_string: true } },
    });
    expect(buildRule({ kind: "rootToWww", status: 301 }, "a.com").expression).toBe('(http.host eq "a.com")');
  });

  it("builds custom conditions, AND binding tighter than OR, with values escaped", () => {
    const r = buildRule({
      kind: "custom", status: 301, target: "https://@/new", preserveQuery: false,
      conditions: [
        { join: "and", field: "host", op: "eq", value: "@" },
        { join: "and", field: "path", op: "starts", value: "/old" },
        { join: "or", field: "country", op: "eq", value: "DE" },
        { join: "and", field: "query", op: "contains", value: 'a"b' },
        { join: "and", field: "url", op: "wildcard", value: "https://@/x/*" },
      ],
    }, "a.com");
    expect(r.expression).toBe('(http.host eq "a.com" and starts_with(http.request.uri.path, "/old")) or (ip.src.country eq "DE" and http.request.uri.query contains "a\\"b" and http.request.full_uri wildcard "https://a.com/x/*")');
    expect(r.action_parameters.from_value.target_url).toEqual({ value: "https://a.com/new" });
  });
});

describe("hostsFor", () => {
  it("lists the hostnames a redirect needs DNS for", () => {
    expect(hostsFor(whole, "a.com")).toEqual(["a.com", "www.a.com"]);
    expect(hostsFor({ kind: "wwwToRoot", status: 301 }, "a.com")).toEqual(["www.a.com"]);
    expect(hostsFor({ kind: "custom", status: 301, target: "https://x", preserveQuery: true, conditions: [{ join: "and", field: "host", op: "eq", value: "shop.@" }] }, "a.com")).toEqual(["shop.a.com"]);
  });
});

describe("planRedirects", () => {
  const rec = (name: string, type: string, proxied: boolean): DnsRecord => ({ id: name, zoneId: "z1", domain: "a.com", type, name, content: "x", ttl: 1, priority: "", proxied, proxiable: true });
  const rule = (expression: string, id = "r1"): ExistingRule => ({ id, expression, description: "x", rulesetId: "rs1" });

  it("creates the ruleset with the rule when the domain has none, and adds placeholder DNS where missing", () => {
    const p = planRedirects(whole, [Z], { z1: null }, [rec("a.com", "A", false)], { existing: "replace", placeholders: true });
    expect(p.items.map((i) => i.action)).toEqual(["placeholder", "init"]);
    expect(p.items[0]).toMatchObject({ host: "www.a.com" });
    expect(p.warnings).toEqual(["a.com: a.com has a DNS record that is not proxied; the redirect will not run until it is proxied."]);
  });

  it("replaces a rule with the same source by default, or skips, or adds", () => {
    const existing = { z1: { rulesetId: "rs1", rules: [rule('(http.host eq "a.com" or http.host eq "www.a.com")')] } };
    const records = [rec("a.com", "A", true), rec("www.a.com", "CNAME", true)];
    expect(planRedirects(whole, [Z], existing, records, { existing: "replace", placeholders: true }).items).toMatchObject([{ action: "replace", ruleId: "r1", rulesetId: "rs1" }]);
    expect(planRedirects(whole, [Z], existing, records, { existing: "skip", placeholders: true }).items).toMatchObject([{ action: "skip" }]);
    expect(planRedirects(whole, [Z], existing, records, { existing: "add", placeholders: true }).items).toMatchObject([{ action: "add", rulesetId: "rs1" }]);
  });
});

describe("sameSource and copyRuleTo", () => {
  it("compares expressions ignoring spacing and case of keywords", () => {
    expect(sameSource('(http.host eq "a.com")', '( http.host  eq "a.com" )')).toBe(true);
  });
  it("copies a rule to another domain by swapping the domain name", () => {
    const copy = copyRuleTo(
      { expression: '(http.host eq "a.com")', description: "cfbm: whole domain a.com", action: "redirect", enabled: true,
        action_parameters: { from_value: { status_code: 301, target_url: { value: "https://a.com.example/" } } } },
      "a.com", "b.net",
    );
    expect(copy.expression).toBe('(http.host eq "b.net")');
    expect(copy.description).toBe("cfbm: whole domain b.net");
    expect(copy.action_parameters.from_value.target_url).toEqual({ value: "https://a.com.example/" });
  });
});

describe("hostsFromExpression", () => {
  it("finds hostnames in host conditions", () => {
    expect(hostsFromExpression('(http.host eq "A.com" or http.host eq "www.a.com") and x')).toEqual(["a.com", "www.a.com"]);
  });
});

describe("copyRuleTo targets", () => {
  it("rewrites the domain in the target too, so a copied www to root rule points at the new domain", () => {
    const copy = copyRuleTo(buildRule({ kind: "wwwToRoot", status: 301 }, "a.com"), "a.com", "b.net");
    expect(copy.expression).toBe('(http.host eq "www.b.net")');
    expect(copy.action_parameters.from_value.target_url).toEqual({ expression: 'concat("https://b.net", http.request.uri.path)' });
  });
  it("leaves a different host that only starts with the domain alone", () => {
    const r = buildRule({ kind: "whole", target: "https://a.com.example/x", status: 301, keepPath: false, includeWww: false }, "a.com");
    expect(copyRuleTo(r, "a.com", "b.net").action_parameters.from_value.target_url).toEqual({ value: "https://a.com.example/x" });
  });
});
