/** The Filter editor's model and evaluator. Pure; runs in the browser on rows already loaded. */
export type Kind = "text" | "number" | "date" | "bool" | "choice";
export type Op =
  | "eq" | "ne" | "gt" | "ge" | "lt" | "le" | "between" | "notBetween"
  | "contains" | "notContains" | "begins" | "ends" | "like" | "notLike"
  | "anyOf" | "noneOf" | "blank" | "notBlank";
export type Condition = { type: "cond"; id: string; column: string; op: Op; values: string[] };
export type Group = { type: "group"; id: string; logic: "and" | "or" | "notAnd" | "notOr"; children: (Condition | Group)[] };

export const OP_LABEL: Record<Op, string> = {
  eq: "Equals", ne: "Does not equal", gt: "Is greater than", ge: "Is greater than or equal to",
  lt: "Is less than", le: "Is less than or equal to", between: "Is between", notBetween: "Is not between",
  contains: "Contains", notContains: "Does not contain", begins: "Begins with", ends: "Ends with",
  like: "Is like", notLike: "Is not like", anyOf: "Is any of", noneOf: "Is none of", blank: "Is blank", notBlank: "Is not blank",
};
export const LOGIC_LABEL: Record<Group["logic"], string> = { and: "And", or: "Or", notAnd: "Not And", notOr: "Not Or" };

const ORDERED: Op[] = ["eq", "ne", "gt", "ge", "lt", "le", "between", "notBetween"];
export function opsFor(kind: Kind): Op[] {
  switch (kind) {
    case "bool":
      return ["eq", "ne", "blank", "notBlank"];
    case "choice":
      return ["eq", "ne", "anyOf", "noneOf", "blank", "notBlank"];
    case "number":
    case "date":
      return [...ORDERED, "anyOf", "noneOf", "blank", "notBlank"];
    default:
      return [...ORDERED, "contains", "notContains", "begins", "ends", "like", "notLike", "anyOf", "noneOf", "blank", "notBlank"];
  }
}

/** How many values an operator takes: 0, 1, 2, or "many" (one per line). */
export function arity(op: Op): 0 | 1 | 2 | "many" {
  if (op === "blank" || op === "notBlank") return 0;
  if (op === "between" || op === "notBetween") return 2;
  if (op === "anyOf" || op === "noneOf") return "many";
  return 1;
}

let seq = 0;
export const newId = () => `f${++seq}`;
export const emptyGroup = (): Group => ({ type: "group", id: newId(), logic: "and", children: [] });

export function countConditions(g: Group): number {
  return g.children.reduce((n, ch) => n + (ch.type === "cond" ? 1 : countConditions(ch)), 0);
}

const isBlank = (v: unknown) => v === undefined || v === null || String(v).trim() === "";

function compare(kind: Kind, a: unknown, b: string): number {
  if (kind === "number") return Number(a) - Number(b);
  if (kind === "date") return Date.parse(String(a)) - Date.parse(b);
  if (kind === "bool") return String(Boolean(a)) === b.toLowerCase() ? 0 : 1;
  return String(a ?? "").toLowerCase().localeCompare(b.toLowerCase());
}

function likeToRegex(pattern: string): RegExp {
  const body = pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/%/g, ".*").replace(/_/g, ".");
  return new RegExp(`^${body}$`, "is");
}

function evalCond(c: Condition, row: Record<string, unknown>, kind: Kind): boolean {
  const v = row[c.column];
  const n = arity(c.op);
  const vals = n === "many" ? c.values.flatMap((x) => x.split(/\r?\n/)).map((x) => x.trim()).filter(Boolean) : c.values;
  if (n === 0) return c.op === "blank" ? isBlank(v) : !isBlank(v);
  if ((n === 1 && isBlank(vals[0])) || (n === 2 && (isBlank(vals[0]) || isBlank(vals[1]))) || (n === "many" && vals.length === 0)) return true;
  if (c.op !== "ne" && c.op !== "noneOf" && c.op !== "notContains" && c.op !== "notLike" && c.op !== "notBetween" && isBlank(v)) return false;
  const text = String(v ?? "").toLowerCase();
  const x = vals[0]!;
  switch (c.op) {
    case "eq": return compare(kind, v, x) === 0;
    case "ne": return compare(kind, v, x) !== 0;
    case "gt": return compare(kind, v, x) > 0;
    case "ge": return compare(kind, v, x) >= 0;
    case "lt": return compare(kind, v, x) < 0;
    case "le": return compare(kind, v, x) <= 0;
    case "between": return compare(kind, v, x) >= 0 && compare(kind, v, vals[1]!) <= 0;
    case "notBetween": return !(compare(kind, v, x) >= 0 && compare(kind, v, vals[1]!) <= 0);
    case "contains": return text.includes(x.toLowerCase());
    case "notContains": return !text.includes(x.toLowerCase());
    case "begins": return text.startsWith(x.toLowerCase());
    case "ends": return text.endsWith(x.toLowerCase());
    case "like": return likeToRegex(x).test(String(v ?? ""));
    case "notLike": return !likeToRegex(x).test(String(v ?? ""));
    case "anyOf": return vals.some((y) => compare(kind, v, y) === 0);
    case "noneOf": return !vals.some((y) => compare(kind, v, y) === 0);
    default: return true;
  }
}

export function evaluate(g: Group, row: Record<string, unknown>, kinds: Record<string, Kind>): boolean {
  const results = g.children.map((ch) => (ch.type === "cond" ? evalCond(ch, row, kinds[ch.column] ?? "text") : evaluate(ch, row, kinds)));
  if (results.length === 0) return true;
  const any = results.some(Boolean);
  const all = results.every(Boolean);
  return g.logic === "and" ? all : g.logic === "or" ? any : g.logic === "notAnd" ? !all : !any;
}
