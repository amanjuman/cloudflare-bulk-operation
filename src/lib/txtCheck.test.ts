import { describe, expect, it } from "vitest";
import type { DnsRecord } from "./dns";
import { checkTxt, mergeSpf, quoteTxt, txtValue } from "./txtCheck";

let n = 0;
const txt = (name: string, content: string, domain = "a.com"): DnsRecord => ({
  id: `r${++n}`, zoneId: "za", domain, type: "TXT", name, content, ttl: 1, priority: "", proxied: false, proxiable: false,
});
const kinds = (r: DnsRecord[]) => checkTxt(r).map((f) => f.kind);

describe("quoting", () => {
  it("wraps plain values in quotes, escaping quotes and backslashes, and leaves quoted ones alone", () => {
    expect(quoteTxt("v=spf1 -all")).toBe('"v=spf1 -all"');
    expect(quoteTxt('say "hi" \\ ok')).toBe('"say \\"hi\\" \\\\ ok"');
    expect(quoteTxt('"v=spf1 -all"')).toBe('"v=spf1 -all"');
    expect(quoteTxt('"part one" "part two"')).toBe('"part one" "part two"');
  });

  it("splits values longer than 255 characters into quoted parts", () => {
    const key = "v=DKIM1; k=rsa; p=" + "A".repeat(400);
    const q = quoteTxt(key);
    const parts = [...q.matchAll(/"([^"]*)"/g)].map((m) => m[1]!);
    expect(parts.map((p) => p.length)).toEqual([255, key.length - 255]);
    expect(txtValue(q)).toBe(key);
  });

  it("reads the real value of quoted, split and plain records", () => {
    expect(txtValue('"abc" "def"')).toBe("abcdef");
    expect(txtValue('"a \\"b\\""')).toBe('a "b"');
    expect(txtValue("plain text")).toBe("plain text");
  });
});

describe("mergeSpf", () => {
  it("combines the mechanisms once each and keeps the softest all", () => {
    expect(mergeSpf(["v=spf1 include:_spf.google.com -all", "v=spf1 include:spf.protection.outlook.com include:_spf.google.com ~all"]))
      .toEqual({ value: "v=spf1 include:_spf.google.com include:spf.protection.outlook.com ~all", warnings: [expect.stringMatching(/ended differently.*~all/)] });
  });

  it("refuses to merge records that use redirect=", () => {
    expect(mergeSpf(["v=spf1 redirect=_spf.example.net", "v=spf1 a -all"]).value).toBeNull();
  });
});

describe("checkTxt", () => {
  it("offers to quote plain TXT records", () => {
    const r = txt("a.com", "google-site-verification=abc");
    const [f] = checkTxt([r]);
    expect(f).toMatchObject({ kind: "quote", fixable: true });
    expect(f!.changes).toEqual([expect.objectContaining({ kind: "update", recordId: r.id, patch: expect.objectContaining({ content: '"google-site-verification=abc"' }) })]);
    expect(checkTxt([txt("a.com", '"already"')])).toEqual([]);
  });

  it("merges several SPF records on one name into one, quoted, deleting the rest", () => {
    const a = txt("a.com", '"v=spf1 include:_spf.google.com ~all"');
    const b = txt("a.com", "v=spf1 include:mailgun.org ~all");
    const f = checkTxt([a, b]);
    expect(f.map((x) => x.kind)).toEqual(["spf-merge"]);
    expect(f[0]!.changes).toEqual([
      expect.objectContaining({ kind: "update", recordId: a.id, patch: expect.objectContaining({ content: '"v=spf1 include:_spf.google.com include:mailgun.org ~all"' }) }),
      expect.objectContaining({ kind: "delete", record: b }),
    ]);
  });

  it("keeps one DMARC record when there are several, and removes exact duplicates", () => {
    const d1 = txt("_dmarc.a.com", '"v=DMARC1; p=none"');
    const d2 = txt("_dmarc.a.com", '"v=DMARC1; p=reject; rua=mailto:r@a.com"');
    const f = checkTxt([d1, d2]);
    expect(f[0]).toMatchObject({ kind: "dmarc-multiple" });
    expect(f[0]!.changes).toEqual([expect.objectContaining({ kind: "delete", record: d1 })]);
    const x1 = txt("a.com", '"hello"'), x2 = txt("a.com", "hello");
    const dup = checkTxt([x1, x2]);
    expect(dup.map((x) => x.kind)).toEqual(["duplicate"]);
    expect(dup[0]!.changes).toEqual([expect.objectContaining({ kind: "delete", record: x2 })]);
  });

  it("warns about risky SPF and misplaced DMARC without changing them", () => {
    expect(kinds([txt("a.com", '"v=spf1 +all"')])).toEqual(["spf-plus-all"]);
    expect(kinds([txt("a.com", '"v=spf1 include:x.com"')])).toEqual(["spf-no-all"]);
    expect(kinds([txt("a.com", '"v=spf1 ptr -all"')])).toEqual(["spf-ptr"]);
    const many = '"v=spf1 ' + Array.from({ length: 11 }, (_, i) => `include:s${i}.com`).join(" ") + ' -all"';
    expect(kinds([txt("a.com", many)])).toEqual(["spf-lookups"]);
    expect(kinds([txt("a.com", '"v=DMARC1; p=none"')])).toEqual(["dmarc-misplaced"]);
    for (const f of checkTxt([txt("a.com", '"v=spf1 +all"')])) expect(f.fixable).toBe(false);
  });
});
