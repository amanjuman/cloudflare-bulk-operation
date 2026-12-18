import { describe, expect, it } from "vitest";
import {
  DEFAULT_POLICY, fqdn, guessMapping, mergeChanges, parseCsv, planAdd, planDelete, planEdit, planFindReplace,
  planMatching, planQuickTxt, toApiBody, updateBody, type DnsRecord,
} from "./dns";

const D1 = { id: "z1", name: "a.com" };
const D2 = { id: "z2", name: "b.net" };
let n = 0;
const rec = (domain: typeof D1, type: string, name: string, content: string, extra: Partial<DnsRecord> = {}): DnsRecord => ({
  id: `r${++n}`, zoneId: domain.id, domain: domain.name, type, name, content, ttl: 1, priority: "", proxied: false, proxiable: true, ...extra,
});
const input = (type: string, name: string, content: string, extra = {}) => ({ type, name, content, ttl: 1, proxied: false, ...extra });
const opts = { atInName: true, atInContent: false, policy: DEFAULT_POLICY };

describe("fqdn", () => {
  it("expands @, short names and keeps full names", () => {
    expect(fqdn("@", "a.com")).toBe("a.com");
    expect(fqdn("", "a.com")).toBe("a.com");
    expect(fqdn("www", "a.com")).toBe("www.a.com");
    expect(fqdn("www.a.com", "a.com")).toBe("www.a.com");
    expect(fqdn("WWW.A.COM.", "a.com")).toBe("www.a.com");
  });
});

describe("planAdd", () => {
  it("creates the record on every picked domain, with @ replaced in content when asked", () => {
    const r = planAdd([input("TXT", "@", "site=@")], [D1, D2], [], { ...opts, atInContent: true });
    expect(r.changes).toEqual([
      { kind: "create", zoneId: "z1", domain: "a.com", record: input("TXT", "a.com", "site=a.com") },
      { kind: "create", zoneId: "z2", domain: "b.net", record: input("TXT", "b.net", "site=b.net") },
    ]);
  });

  it("skips a record identical to an existing one (TXT quotes and case ignored)", () => {
    const existing = [rec(D1, "TXT", "a.com", '"hello"'), rec(D1, "CNAME", "www.a.com", "Target.example.")];
    const r = planAdd([input("TXT", "@", "hello"), input("CNAME", "www", "target.example")], [D1], existing, opts);
    expect(r.changes).toEqual([]);
    expect(r.skipped.map((s) => s.reason)).toEqual(["already exists", "already exists"]);
  });

  it("replaces A records by default: updates the first match and deletes the rest", () => {
    const a1 = rec(D1, "A", "a.com", "192.0.2.1");
    const a2 = rec(D1, "A", "a.com", "192.0.2.2");
    const r = planAdd([input("A", "@", "192.0.2.9", { proxied: true })], [D1], [a1, a2], opts);
    expect(r.changes).toEqual([
      { kind: "update", zoneId: "z1", domain: "a.com", recordId: a1.id, before: a1, patch: { content: "192.0.2.9", ttl: 1, proxied: true } },
      { kind: "delete", zoneId: "z1", domain: "a.com", record: a2 },
    ]);
  });

  it("adds TXT and MX alongside by default, and honours Skip", () => {
    const t = rec(D1, "TXT", "a.com", "old");
    expect(planAdd([input("TXT", "@", "new")], [D1], [t], opts).changes[0]!.kind).toBe("create");
    const r = planAdd([input("TXT", "@", "new")], [D1], [t], { ...opts, policy: { ...DEFAULT_POLICY, TXT: "skip" } });
    expect(r.changes).toEqual([]);
    expect(r.skipped[0]!.reason).toMatch(/different content/);
  });

  it("treats a CNAME meeting other records on the same name as a conflict unless Replace", () => {
    const a = rec(D1, "A", "www.a.com", "192.0.2.1");
    const skip = planAdd([input("CNAME", "www", "x.example")], [D1], [a], { ...opts, policy: { ...DEFAULT_POLICY, CNAME: "skip" } });
    expect(skip.skipped[0]!.reason).toMatch(/conflict/i);
    const replace = planAdd([input("CNAME", "www", "x.example")], [D1], [a], opts);
    expect(replace.changes.map((c) => c.kind)).toEqual(["delete", "create"]);
    const c = rec(D1, "CNAME", "mail.a.com", "x.example");
    expect(planAdd([input("TXT", "mail", "v")], [D1], [c], opts).skipped[0]!.reason).toMatch(/conflict/i);
  });

  it("drops proxied for types that cannot be proxied, and keeps MX priority", () => {
    const r = planAdd([input("MX", "@", "mx.a.com", { proxied: true, priority: 10 })], [D1], [], opts);
    expect(r.changes[0]).toMatchObject({ record: { type: "MX", proxied: false, priority: 10 } });
  });
});

describe("planMatching (quick change with a condition)", () => {
  it("deletes records that match type, name and value, with * for anything", () => {
    const keep = rec(D1, "TXT", "a.com", "keep");
    const kill1 = rec(D1, "TXT", "a.com", "google-site-verification=1");
    const kill2 = rec(D2, "TXT", "b.net", "google-site-verification=2");
    const r = planMatching("delete", { type: "TXT", name: "@", content: "google-site-verification=*" }, null, [D1, D2], [keep, kill1, kill2]);
    expect(r.map((c) => (c.kind === "delete" ? c.record.id : ""))).toEqual([kill1.id, kill2.id]);
  });

  it("with Add, replaces the matching record only on domains where it exists", () => {
    const old = rec(D1, "A", "a.com", "192.0.2.1");
    const r = planMatching("add", { type: "A", name: "@", content: "*" }, input("A", "@", "198.51.100.1"), [D1, D2], [old]);
    expect(r).toEqual([{ kind: "update", zoneId: "z1", domain: "a.com", recordId: old.id, before: old, patch: { content: "198.51.100.1", ttl: 1, proxied: false } }]);
  });
});

describe("planQuickTxt", () => {
  it("adds each TXT value at the root unless already there", () => {
    const r = planQuickTxt(["v=spf1 -all", "token=1"], [D1, D2], [rec(D1, "TXT", "a.com", "token=1")]);
    expect(r.map((c) => `${c.domain} ${c.kind === "create" ? c.record.content : ""}`)).toEqual(["a.com v=spf1 -all", "b.net v=spf1 -all", "b.net token=1"]);
  });
});

describe("edit, find and replace, delete", () => {
  const a = rec(D1, "A", "a.com", "192.0.2.1");
  const mx = rec(D1, "MX", "a.com", "mx.a.com", { proxiable: false });
  it("edits only the fields given, and proxied only where it can apply", () => {
    expect(planEdit([a, mx], { ttl: 300, proxied: true })).toEqual([
      { kind: "update", zoneId: "z1", domain: "a.com", recordId: a.id, before: a, patch: { ttl: 300, proxied: true } },
      { kind: "update", zoneId: "z1", domain: "a.com", recordId: mx.id, before: mx, patch: { ttl: 300 } },
    ]);
  });
  it("finds and replaces in content", () => {
    expect(planFindReplace([a, mx], "192.0.2.1", "203.0.113.5")).toEqual([
      { kind: "update", zoneId: "z1", domain: "a.com", recordId: a.id, before: a, patch: { content: "203.0.113.5" } },
    ]);
  });
  it("deletes", () => {
    expect(planDelete([a])).toEqual([{ kind: "delete", zoneId: "z1", domain: "a.com", record: a }]);
  });
});

describe("mergeChanges", () => {
  const a = rec(D1, "A", "a.com", "192.0.2.1");
  it("merges edits of the same record, lets a delete win, and drops duplicate creates", () => {
    const create = { kind: "create" as const, zoneId: "z1", domain: "a.com", record: input("TXT", "a.com", "x") };
    let list = mergeChanges([], [{ kind: "update", zoneId: "z1", domain: "a.com", recordId: a.id, before: a, patch: { ttl: 300 } }, create]);
    list = mergeChanges(list, [{ kind: "update", zoneId: "z1", domain: "a.com", recordId: a.id, before: a, patch: { content: "192.0.2.2" } }, create]);
    expect(list).toHaveLength(2);
    expect(list[0]).toMatchObject({ patch: { ttl: 300, content: "192.0.2.2" } });
    list = mergeChanges(list, planDelete([a]));
    expect(list.map((c) => c.kind)).toEqual(["delete", "create"]);
  });
});

describe("toApiBody", () => {
  it("turns SRV and CAA content into Cloudflare's data form", () => {
    expect(toApiBody(input("SRV", "_sip._tcp.a.com", "5 5060 sip.a.com", { priority: 10 }))).toEqual({
      type: "SRV", name: "_sip._tcp.a.com", ttl: 1, data: { priority: 10, weight: 5, port: 5060, target: "sip.a.com" },
    });
    expect(toApiBody(input("CAA", "a.com", '0 issue "letsencrypt.org"'))).toEqual({
      type: "CAA", name: "a.com", ttl: 1, data: { flags: 0, tag: "issue", value: "letsencrypt.org" },
    });
    expect(toApiBody(input("A", "a.com", "192.0.2.1", { proxied: true }))).toEqual({ type: "A", name: "a.com", content: "192.0.2.1", ttl: 1, proxied: true });
  });
});

describe("CSV import helpers", () => {
  it("parses quoted fields, strips a BOM and detects the separator", () => {
    expect(parseCsv('\uFEFFdomain;type;value\na.com;TXT;"x;y ""q"""\n')).toEqual([["domain", "type", "value"], ["a.com", "TXT", 'x;y "q"']]);
    expect(parseCsv("a\tb\n1\t2")).toEqual([["a", "b"], ["1", "2"]]);
  });
  it("guesses which column is which", () => {
    expect(guessMapping(["Domain", "Record Type", "Host", "Value", "TTL", "Priority", "Proxy"])).toEqual({
      domain: 0, type: 1, name: 2, content: 3, ttl: 4, priority: 5, proxied: 6,
    });
  });
});

describe("review fixes", () => {
  const opts = { atInName: true, atInContent: false, policy: DEFAULT_POLICY };

  it("replacing with a CNAME never deletes MX, TXT or other records; it skips the domain instead", () => {
    const records = [rec(D1, "A", "a.com", "192.0.2.1"), rec(D1, "MX", "a.com", "mx.a.com", { priority: 10 }), rec(D1, "TXT", "a.com", "v=spf1 -all")];
    const r = planAdd([{ type: "CNAME", name: "@", content: "host.example", ttl: 1, proxied: true }], [D1], records, opts);
    expect(r.changes).toEqual([]);
    expect(r.skipped[0]!.reason).toMatch(/MX, TXT/);
  });

  it("replacing with a CNAME still removes A/AAAA records when nothing else shares the name", () => {
    const records = [rec(D1, "A", "www.a.com", "192.0.2.1"), rec(D1, "AAAA", "www.a.com", "2001:db8::1")];
    const r = planAdd([{ type: "CNAME", name: "www", content: "a.com", ttl: 1, proxied: true }], [D1], records, opts);
    expect(r.changes.map((c) => c.kind)).toEqual(["delete", "delete", "create"]);
  });

  it("replace-where-matching only touches records of the new record's type, never renames, and keeps one per name", () => {
    const records = [
      rec(D1, "AAAA", "www.a.com", "2001:db8::1"), rec(D1, "A", "www.a.com", "192.0.2.1"), rec(D1, "A", "www.a.com", "192.0.2.2"), rec(D1, "A", "shop.a.com", "192.0.2.1"),
    ];
    const c = planMatching("add", { type: "*", name: "*", content: "*" }, { type: "A", name: "@", content: "203.0.113.9", ttl: 1, proxied: true }, [D1], records);
    expect(c.map((x) => (x.kind === "update" ? `update ${x.before.name} ${x.before.content} ${JSON.stringify(x.patch)}` : `${x.kind} ${x.kind === "delete" ? x.record.content : ""}`))).toEqual([
      'update www.a.com 192.0.2.1 {"content":"203.0.113.9","ttl":1,"proxied":true}',
      "delete 192.0.2.2",
      'update shop.a.com 192.0.2.1 {"content":"203.0.113.9","ttl":1,"proxied":true}',
    ]);
  });

  it("an SRV update keeps the record's priority and sends all SRV fields", () => {
    const srv = rec(D1, "SRV", "_sip._tcp.a.com", "5 5060 sip.a.com", { priority: 20 });
    expect(updateBody(srv, { content: "5 5061 sip.a.com" })).toEqual({ type: "SRV", data: { priority: 20, weight: 5, port: 5061, target: "sip.a.com" } });
    expect(updateBody(srv, { priority: 30 })).toEqual({ type: "SRV", data: { priority: 30, weight: 5, port: 5060, target: "sip.a.com" } });
    expect(updateBody(srv, { ttl: 300 })).toEqual({ type: "SRV", ttl: 300 });
  });

  it("other updates send only what changed, with the record's own type", () => {
    const a = rec(D1, "A", "a.com", "192.0.2.1");
    expect(updateBody(a, { content: "192.0.2.5" })).toEqual({ type: "A", content: "192.0.2.5" });
  });
});
