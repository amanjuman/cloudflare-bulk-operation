import { describe, expect, it } from "vitest";
import { dmarcValue, planDmarc, type DmarcOptions } from "./dmarc";
import type { DnsRecord } from "./dns";

const A = { id: "z1", name: "a.com" };
const B = { id: "z2", name: "b.net" };
const C = { id: "z3", name: "c.org" };
const base: DmarcOptions = { policy: "quarantine", subdomainPolicy: "", pct: 100, rua: "dmarc@{domain}", ruf: "", adkim: "r", aspf: "r" };
let n = 0;
const txt = (z: typeof A, name: string, content: string): DnsRecord => ({ id: `r${++n}`, zoneId: z.id, domain: z.name, type: "TXT", name, content, ttl: 1, priority: "", proxied: false, proxiable: false });

describe("dmarcValue", () => {
  it("builds the record, filling {domain} in report addresses and leaving out defaults", () => {
    expect(dmarcValue(base, "a.com")).toBe("v=DMARC1; p=quarantine; rua=mailto:dmarc@a.com");
  });
  it("adds the optional tags when set", () => {
    expect(dmarcValue({ ...base, policy: "reject", subdomainPolicy: "none", pct: 50, ruf: "f@x.io", adkim: "s", aspf: "s" }, "a.com"))
      .toBe("v=DMARC1; p=reject; sp=none; pct=50; rua=mailto:dmarc@a.com; ruf=mailto:f@x.io; adkim=s; aspf=s");
  });
  it("accepts several report addresses separated by commas and keeps an existing mailto:", () => {
    expect(dmarcValue({ ...base, policy: "none", rua: "a@x.io, mailto:b@y.io" }, "a.com")).toBe("v=DMARC1; p=none; rua=mailto:a@x.io,mailto:b@y.io");
  });
});

describe("planDmarc", () => {
  const records = [
    txt(A, "_dmarc.a.com", '"v=DMARC1; p=none"'),
    txt(B, "_dmarc.b.net", "v=DMARC1; p=quarantine; rua=mailto:dmarc@b.net"),
    txt(C, "c.org", "v=spf1 -all"),
  ];

  it("creates where missing, replaces a different one, and skips one that already matches", () => {
    const r = planDmarc(base, [A, B, C], records, "replace");
    expect(r.changes.map((c) => `${c.kind} ${c.domain}`)).toEqual(["update a.com", "create c.org"]);
    expect(r.changes[0]).toMatchObject({ patch: { content: "v=DMARC1; p=quarantine; rua=mailto:dmarc@a.com" } });
    expect(r.changes[1]).toMatchObject({ record: { type: "TXT", name: "_dmarc.c.org", content: "v=DMARC1; p=quarantine; rua=mailto:dmarc@c.org" } });
    expect(r.skipped).toEqual([{ domain: "b.net", label: "TXT _dmarc.b.net", reason: "already set" }]);
  });

  it("leaves existing DMARC records alone when asked to", () => {
    const r = planDmarc(base, [A, C], records, "skip");
    expect(r.changes.map((c) => `${c.kind} ${c.domain}`)).toEqual(["create c.org"]);
    expect(r.skipped[0]).toMatchObject({ domain: "a.com", reason: 'has a DMARC record: v=DMARC1; p=none' });
  });

  it("removes extra DMARC records, since a domain may only have one", () => {
    const dup = [txt(A, "_dmarc.a.com", "v=DMARC1; p=none"), txt(A, "_dmarc.a.com", "v=DMARC1; p=reject"), txt(A, "_dmarc.a.com", "unrelated-verification=1")];
    const r = planDmarc(base, [A], dup, "replace");
    expect(r.changes.map((c) => c.kind)).toEqual(["update", "delete"]);
  });
});

describe("keeping report addresses", () => {
  const cfReports = txt(A, "_dmarc.a.com", '"v=DMARC1; p=none; rua=mailto:abc@dmarc-reports.cloudflare.net"');

  it("keeps the existing rua and ruf addresses when replacing, and adds new ones", () => {
    const r = planDmarc({ ...base, rua: "dmarc@{domain}", keepReports: true }, [A], [cfReports], "replace");
    expect(r.changes[0]).toMatchObject({ patch: { content: "v=DMARC1; p=quarantine; rua=mailto:abc@dmarc-reports.cloudflare.net,mailto:dmarc@a.com" } });
  });

  it("does not repeat an address that is already there", () => {
    const r = planDmarc({ ...base, policy: "reject", rua: "abc@dmarc-reports.cloudflare.net", keepReports: true }, [A], [cfReports], "replace");
    expect(r.changes[0]).toMatchObject({ patch: { content: "v=DMARC1; p=reject; rua=mailto:abc@dmarc-reports.cloudflare.net" } });
  });

  it("drops them when told to", () => {
    const r = planDmarc({ ...base, rua: "", keepReports: false }, [A], [cfReports], "replace");
    expect(r.changes[0]).toMatchObject({ patch: { content: "v=DMARC1; p=quarantine" } });
  });
});
