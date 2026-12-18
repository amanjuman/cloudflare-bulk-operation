import { describe, expect, it } from "vitest";
import { matchesSearch, sortRows } from "./table";

const rows = [
  { name: "b.com", n: 2, ns: "kim.ns" },
  { name: "A.com", n: 10, ns: "rita.ns" },
  { name: "c.org", n: 1, ns: "kim.ns" },
];

describe("matchesSearch", () => {
  it("matches any listed field, ignoring case and surrounding space", () => {
    expect(rows.filter((r) => matchesSearch(r, "  RITA ", ["name", "ns"])).map((r) => r.name)).toEqual(["A.com"]);
    expect(rows.filter((r) => matchesSearch(r, "", ["name"]))).toHaveLength(3);
  });
});

describe("sortRows", () => {
  it("sorts text case-insensitively and numbers numerically, both directions, without mutating", () => {
    expect(sortRows(rows, "name", "asc").map((r) => r.name)).toEqual(["A.com", "b.com", "c.org"]);
    expect(sortRows(rows, "n", "desc").map((r) => r.n)).toEqual([10, 2, 1]);
    expect(rows[0]!.name).toBe("b.com");
  });
});
