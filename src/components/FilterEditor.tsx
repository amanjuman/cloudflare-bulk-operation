import { useEffect } from "react";
import { arity, emptyGroup, LOGIC_LABEL, newId, OP_LABEL, opsFor, type Condition, type Group, type Kind } from "../lib/filter";

export type FilterColumn = { key: string; label: string; kind: Kind; choices?: string[] };
type Props = { value: Group; onChange: (g: Group) => void; columns: FilterColumn[]; onClose: () => void };

function replace(g: Group, id: string, next: Condition | Group | null): Group {
  return {
    ...g,
    children: g.children.flatMap((ch) => (ch.id === id ? (next ? [next] : []) : ch.type === "group" ? [replace(ch, id, next)] : [ch])),
  };
}

export function FilterEditor({ value, onChange, columns, onClose }: Props) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const set = (id: string, next: Condition | Group | null) => onChange(id === value.id && next?.type === "group" ? next : replace(value, id, next));

  function groupView(g: Group, depth: number) {
    const addCond = () => {
      const col = columns[0]!;
      const c: Condition = { type: "cond", id: newId(), column: col.key, op: opsFor(col.kind)[0]!, values: [] };
      set(g.id, { ...g, children: [...g.children, c] });
    };
    return (
      <div className={`fgroup${depth ? " nested" : ""}`} key={g.id}>
        <div className="row">
          <select aria-label="Group logic" value={g.logic} onChange={(e) => set(g.id, { ...g, logic: e.target.value as Group["logic"] })}>
            {Object.entries(LOGIC_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
          <button className="btn" onClick={addCond}>+ Condition</button>
          <button className="btn" onClick={() => set(g.id, { ...g, children: [...g.children, emptyGroup()] })}>+ Group</button>
          {depth > 0 && <button className="btn link" aria-label="Remove group" onClick={() => set(g.id, null)}>Remove group</button>}
        </div>
        {g.children.map((ch) => (ch.type === "group" ? groupView(ch, depth + 1) : condView(ch)))}
      </div>
    );
  }

  function condView(c: Condition) {
    const col = columns.find((x) => x.key === c.column) ?? columns[0]!;
    const n = arity(c.op);
    const valueInput = (i: number, label: string) =>
      col.kind === "bool" ? (
        <select aria-label={label} value={c.values[i] ?? ""} onChange={(e) => setVal(i, e.target.value)}>
          <option value="">…</option><option value="true">Yes</option><option value="false">No</option>
        </select>
      ) : col.kind === "choice" && n !== "many" && col.choices ? (
        <select aria-label={label} value={c.values[i] ?? ""} onChange={(e) => setVal(i, e.target.value)}>
          <option value="">…</option>
          {col.choices.map((ch) => <option key={ch} value={ch}>{ch}</option>)}
        </select>
      ) : (
        <input aria-label={label} type={col.kind === "date" ? "date" : col.kind === "number" ? "number" : "text"} value={c.values[i] ?? ""} onChange={(e) => setVal(i, e.target.value)} />
      );
    const setVal = (i: number, v: string) => {
      const values = [...c.values];
      values[i] = v;
      set(c.id, { ...c, values });
    };
    return (
      <div className="row fcond" key={c.id}>
        <select aria-label="Column" value={c.column} onChange={(e) => {
          const next = columns.find((x) => x.key === e.target.value)!;
          const ops = opsFor(next.kind);
          set(c.id, { ...c, column: next.key, op: ops.includes(c.op) ? c.op : ops[0]!, values: [] });
        }}>
          {columns.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}
        </select>
        <select aria-label="Operator" value={c.op} onChange={(e) => set(c.id, { ...c, op: e.target.value as Condition["op"] })}>
          {opsFor(col.kind).map((op) => <option key={op} value={op}>{OP_LABEL[op]}</option>)}
        </select>
        {n === 1 && valueInput(0, "Value")}
        {n === 2 && <>{valueInput(0, "From")}<span className="note">and</span>{valueInput(1, "To")}</>}
        {n === "many" && (
          <textarea aria-label="Values, one per line" rows={2} value={c.values[0] ?? ""} onChange={(e) => setVal(0, e.target.value)} />
        )}
        <button className="btn link" aria-label="Remove condition" onClick={() => set(c.id, null)}>✕</button>
      </div>
    );
  }

  return (
    <div className="panel filtereditor" role="dialog" aria-label="Filter editor">
      {groupView(value, 0)}
      <p className="note">Text matching ignores case. In "Is like", % matches any text and _ one character.</p>
      <div className="row">
        <button className="btn" onClick={() => onChange(emptyGroup())}>Clear filter</button>
        <button className="btn primary" onClick={onClose}>Close</button>
      </div>
    </div>
  );
}
