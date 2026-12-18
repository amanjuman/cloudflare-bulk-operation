import { describe, expect, it } from "vitest";
import { countConditions, emptyGroup, evaluate, opsFor, type Group } from "./filter";

const kinds = { name: "text", n: "number", added: "date", proxied: "bool", type: "choice" } as const;
const row = { name: "Shop.Example.com", n: 10, added: "2026-03-06", proxied: true, type: "A", empty: "" };
const g = (logic: Group["logic"], ...children: Group["children"]): Group => ({ type: "group", id: "g", logic, children });
const c = (column: string, op: string, ...values: string[]) => ({ type: "cond" as const, id: Math.random().toString(), column, op: op as never, values });
const ev = (grp: Group, r: Record<string, unknown> = row) => evaluate(grp, r, { ...kinds, empty: "text" });

describe("filter evaluate", () => {
  it.each([
    ["eq", ["shop.example.com"], true], ["ne", ["shop.example.com"], false],
    ["contains", ["EXAMPLE"], true], ["notContains", ["xyz"], true],
    ["begins", ["shop."], true], ["ends", [".com"], true], ["ends", [".net"], false],
    ["like", ["%.example.%"], true], ["like", ["shop_example.com"], true], ["like", ["shop"], false], ["notLike", ["%.net"], true],
    ["anyOf", ["a.com", "shop.example.com"], true], ["noneOf", ["shop.example.com"], false],
    ["blank", [], false], ["notBlank", [], true],
    ["gt", ["shop.a"], true],
  ])("text %s %j → %s", (op, values, expected) => {
    expect(ev(g("and", c("name", op, ...values)))).toBe(expected);
  });

  it("compares numbers as numbers", () => {
    expect(ev(g("and", c("n", "gt", "9")))).toBe(true);
    expect(ev(g("and", c("n", "le", "9")))).toBe(false);
    expect(ev(g("and", c("n", "between", "5", "10")))).toBe(true);
    expect(ev(g("and", c("n", "notBetween", "5", "10")))).toBe(false);
  });

  it("compares dates and yes/no", () => {
    expect(ev(g("and", c("added", "lt", "2026-04-01")))).toBe(true);
    expect(ev(g("and", c("added", "between", "2026-03-06", "2026-03-06")))).toBe(true);
    expect(ev(g("and", c("proxied", "eq", "true")))).toBe(true);
    expect(ev(g("and", c("proxied", "eq", "false")))).toBe(false);
  });

  it("treats blank as empty, missing or whitespace", () => {
    expect(ev(g("and", c("empty", "blank")))).toBe(true);
    expect(ev(g("and", c("missing", "blank")))).toBe(true);
  });

  it("combines groups with And, Or, Not And, Not Or, nested to any depth", () => {
    const yes = c("type", "eq", "A");
    const no = c("type", "eq", "MX");
    expect(ev(g("and", yes, no))).toBe(false);
    expect(ev(g("or", yes, no))).toBe(true);
    expect(ev(g("notAnd", yes, no))).toBe(true);
    expect(ev(g("notOr", yes, no))).toBe(false);
    expect(ev(g("and", yes, g("or", no, g("notOr", no))))).toBe(true);
  });

  it("ignores conditions whose value is not filled in yet, and an empty filter matches everything", () => {
    expect(ev(g("and", c("name", "eq")))).toBe(true);
    expect(ev(emptyGroup())).toBe(true);
  });
});

describe("opsFor", () => {
  it("offers only operators that make sense for the column's kind", () => {
    expect(opsFor("bool")).toEqual(["eq", "ne", "blank", "notBlank"]);
    expect(opsFor("choice")).toEqual(["eq", "ne", "anyOf", "noneOf", "blank", "notBlank"]);
    expect(opsFor("number")).toContain("between");
    expect(opsFor("number")).not.toContain("like");
    expect(opsFor("text")).toContain("like");
  });
});

describe("countConditions", () => {
  it("counts conditions in nested groups", () => {
    expect(countConditions(g("and", c("a", "blank"), g("or", c("b", "blank"), c("c", "blank"))))).toBe(3);
  });
});
