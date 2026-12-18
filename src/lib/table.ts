export type SortDir = "asc" | "desc";

/** True when the trimmed, case-insensitive query appears in any of the given fields. */
export function matchesSearch<T>(row: T, query: string, fields: (keyof T)[]): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return fields.some((f) => String(row[f] ?? "").toLowerCase().includes(q));
}

const collator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });

/** Returns a sorted copy: numbers numerically, everything else as case-insensitive text. */
export function sortRows<T>(rows: T[], key: keyof T, dir: SortDir): T[] {
  const sign = dir === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const x = a[key];
    const y = b[key];
    const c = typeof x === "number" && typeof y === "number" ? x - y : collator.compare(String(x ?? ""), String(y ?? ""));
    return c * sign;
  });
}
