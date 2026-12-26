import { describe, expect, it } from "vitest";
import type { DnsRecord } from "./dns";
import { cloneRows, parseTargets, stageClone, type CloneRow } from "./cloneZone";

let n = 0;
const rec = (zone: string, type: string, name: string, content: string, extra: Partial<DnsRecord> = {}): DnsRecord => ({
  id: `r${++n}`, zoneId: zone === "a.com" ? "za" : zone === "b.com" ? "zb" : "zc", domain: zone, type, name, content,
  ttl: 1, priority: "", proxied: false, proxiable: ["A", "AAAA", "CNAME"].includes(type), ...extra,
});
const A = (type: string, name: string, content: string, extra: Partial<DnsRecord> = {}) => rec("a.com", type, name, content, extra);
const row = (rows: CloneRow[], type: string, name: string) => rows.find((r) => r.type === type && r.name === name)!;

describe("cloneRows", () => {
  it("moves names to the new domain and rewrites the old domain in values, but not look-alike domains", () => {
    const rows = cloneRows([
      A("A", "a.com", "192.0.2.1", { proxied: true }),
      A("CNAME", "www.a.com", "a.com"),
      A("CNAME", "shop.a.com", "shops.mysa.com"),
      A("TXT", "_dmarc.a.com", "v=DMARC1; p=none; rua=mailto:dmarc@a.com"),
      A("MX", "a.com", "mail.a.com", { priority: 10 }),
    ], "a.com");
    expect(row(rows, "A", "@")).toMatchObject({ content: "192.0.2.1", proxied: true, include: true });
    expect(row(rows, "CNAME", "www")).toMatchObject({ content: "{domain}", changed: true });
    expect(row(rows, "CNAME", "shop")).toMatchObject({ content: "shops.mysa.com", changed: false });
    expect(row(rows, "TXT", "_dmarc").content).toBe("v=DMARC1; p=none; rua=mailto:dmarc@{domain}");
    expect(row(rows, "MX", "@")).toMatchObject({ content: "mail.{domain}", priority: 10 });
  });

  it("rewrites Microsoft 365's dashed form of the domain in MX and DKIM selectors, and flags DKIM to check", () => {
    const rows = cloneRows([
      A("MX", "a.com", "a-com.mail.protection.outlook.com", { priority: 0 }),
      A("CNAME", "selector1._domainkey.a.com", "selector1-a-com._domainkey.contoso.onmicrosoft.com"),
    ], "a.com");
    expect(row(rows, "MX", "@").content).toBe("{domain-dashed}.mail.protection.outlook.com");
    const dkim = row(rows, "CNAME", "selector1._domainkey");
    expect(dkim.content).toBe("selector1-{domain-dashed}._domainkey.contoso.onmicrosoft.com");
    expect(dkim.include).toBe(true);
    expect(dkim.note).toMatch(/DKIM/);
  });

  it("leaves out, with a reason, records that only belong to the old domain", () => {
    const rows = cloneRows([
      A("TXT", "a.com", "google-site-verification=abc"),
      A("TXT", "a.com", "MS=ms12345"),
      A("TXT", "_acme-challenge.a.com", "token"),
      A("TXT", "google._domainkey.a.com", "v=DKIM1; k=rsa; p=MIIB"),
      A("MX", "a.com", "route1.mx.cloudflare.net", { priority: 12 }),
      A("TXT", "cf2024-1._domainkey.a.com", "v=DKIM1; h=sha256; k=rsa; p=X"),
      A("MX", "cf-bounce.a.com", "cf-bounce.mx.cloudflare.net", { priority: 10 }),
      A("NS", "a.com", "ns1.example.net"),
      A("NS", "dev.a.com", "ns1.example.net"),
    ], "a.com");
    for (const r of rows.filter((r) => r.name !== "dev")) {
      expect(r.include, `${r.type} ${r.name} ${r.content}`).toBe(false);
      expect(r.note).not.toBe("");
    }
    expect(row(rows, "NS", "dev").include).toBe(true);
    expect(row(rows, "TXT", "google._domainkey").note).toMatch(/DKIM key/);
  });

  it("drops the old domain's Cloudflare DMARC report address", () => {
    const rows = cloneRows([A("TXT", "_dmarc.a.com", "v=DMARC1; p=reject; rua=mailto:abc123@dmarc-reports.cloudflare.net,mailto:me@a.com")], "a.com");
    expect(rows[0]!.content).toBe("v=DMARC1; p=reject; rua=mailto:me@{domain}");
    expect(rows[0]!.note).toMatch(/DMARC Management/);
    const only = cloneRows([A("TXT", "_dmarc.a.com", "v=DMARC1; p=none; rua=mailto:abc@dmarc-reports.cloudflare.net")], "a.com");
    expect(only[0]!.content).toBe("v=DMARC1; p=none");
  });

  it("applies the user's own find and replace pairs to names and values", () => {
    const rows = cloneRows([A("A", "old-app.a.com", "192.0.2.1"), A("TXT", "a.com", "v=spf1 include:tenant-a.example ~all")], "a.com", [["192.0.2.1", "198.51.100.7"], ["tenant-a", "tenant-b"], ["old-app", "app"]]);
    expect(row(rows, "A", "app")).toMatchObject({ content: "198.51.100.7", changed: true });
    expect(row(rows, "TXT", "@").content).toBe("v=spf1 include:tenant-b.example ~all");
  });
});

describe("stageClone", () => {
  const zones = [{ id: "zb", name: "b.com" }, { id: "zc", name: "c.com" }];

  it("fills in each new domain and skips what already exists there", () => {
    const rows = cloneRows([A("CNAME", "www.a.com", "a.com"), A("MX", "a.com", "a-com.mail.protection.outlook.com", { priority: 0 })], "a.com");
    const existing = [rec("c.com", "CNAME", "www.c.com", "c.com")];
    const { changes, skipped } = stageClone(rows, zones, existing, "usual");
    const creates = changes.filter((c) => c.kind === "create").map((c) => c.kind === "create" && `${c.record.type} ${c.record.name} ${c.record.content}`);
    expect(creates).toEqual([
      "CNAME www.b.com b.com",
      "MX b.com b-com.mail.protection.outlook.com",
      "MX c.com c-com.mail.protection.outlook.com",
    ]);
    expect(skipped).toEqual([expect.objectContaining({ domain: "c.com", reason: "already exists" })]);
  });

  it("only copies the ticked rows", () => {
    const rows = cloneRows([A("A", "a.com", "192.0.2.1"), A("TXT", "a.com", "google-site-verification=x")], "a.com");
    expect(stageClone(rows, [zones[0]!], [], "usual").changes).toHaveLength(1);
    rows[1]!.include = true;
    expect(stageClone(rows, [zones[0]!], [], "usual").changes).toHaveLength(2);
  });

  it("replaces the new domain's SPF and DMARC instead of adding a second one, leaving other TXT records alone", () => {
    const rows = cloneRows([A("TXT", "a.com", "v=spf1 include:spf.protection.outlook.com -all"), A("TXT", "_dmarc.a.com", "v=DMARC1; p=reject")], "a.com");
    const spf = rec("b.com", "TXT", "b.com", "v=spf1 -all");
    const verify = rec("b.com", "TXT", "b.com", "google-site-verification=keep");
    const dmarc = rec("b.com", "TXT", "_dmarc.b.com", "v=DMARC1; p=none");
    const { changes } = stageClone(rows, [zones[0]!], [spf, verify, dmarc], "usual");
    expect(changes).toEqual([
      expect.objectContaining({ kind: "update", recordId: spf.id, patch: expect.objectContaining({ content: "v=spf1 include:spf.protection.outlook.com -all" }) }),
      expect.objectContaining({ kind: "update", recordId: dmarc.id, patch: expect.objectContaining({ content: "v=DMARC1; p=reject" }) }),
    ]);
    expect(stageClone(rows, [zones[0]!], [spf, verify, dmarc], "skip").changes).toEqual([]);
  });

  it("with Skip, never touches a record the new domain already has", () => {
    const rows = cloneRows([A("A", "a.com", "192.0.2.1")], "a.com");
    const parked = rec("b.com", "A", "b.com", "203.0.113.9");
    expect(stageClone(rows, [zones[0]!], [parked], "skip").changes).toEqual([]);
    expect(stageClone(rows, [zones[0]!], [parked], "usual").changes).toEqual([expect.objectContaining({ kind: "update", recordId: parked.id })]);
  });
});

describe("parseTargets", () => {
  const all = [{ id: "za", name: "a.com" }, { id: "zb", name: "b.com" }, { id: "zc", name: "c.org" }];
  it("reads one domain per line (or commas/spaces), ignores case, links and repeats, and keeps the pasted order", () => {
    const r = parseTargets("C.org\n https://b.com/path \n\nb.com, c.org.\n", all, "a.com");
    expect(r.zones).toEqual([{ id: "zc", name: "c.org" }, { id: "zb", name: "b.com" }]);
    expect(r.missing).toEqual([]);
    expect(r.hasSource).toBe(false);
  });
  it("lists names that are not in the account and leaves out the domain being copied from", () => {
    const r = parseTargets("b.com\nnew-shop.net\na.com\nnew-shop.net", all, "a.com");
    expect(r.zones).toEqual([{ id: "zb", name: "b.com" }]);
    expect(r.missing).toEqual(["new-shop.net"]);
    expect(r.hasSource).toBe(true);
  });
});
