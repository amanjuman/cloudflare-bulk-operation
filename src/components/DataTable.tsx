import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Icon } from "./icons";
import { useEscape } from "../lib/useEscape";
import { downloadText, toCsv, toTsv } from "../lib/csv";
import { countConditions, emptyGroup, evaluate, type Group, type Kind } from "../lib/filter";
import { matchesSearch, sortRows, type SortDir } from "../lib/table";
import { copyText, type useFlash } from "../lib/useFlash";
import { toXlsx } from "../lib/xlsx";
import { FilterEditor } from "./FilterEditor";
import { FlashMessage } from "./FlashMessage";

export type Column<T> = {
  key: keyof T & string;
  label: string;
  kind: Kind;
  choices?: string[];
  mono?: boolean;
  /** Hidden until switched on under Columns. */
  hidden?: boolean;
  render?: (row: T) => ReactNode;
};

type Props<T> = {
  rows: T[];
  columns: Column<T>[];
  rowId: (r: T) => string;
  selected: Set<string>;
  onSelected: (s: Set<string>) => void;
  noun: string;
  searchPlaceholder: string;
  exportName: string;
  feedback: ReturnType<typeof useFlash>;
  /** Extra controls after the search box (e.g. a status picker). */
  filters?: ReactNode;
  /** Extra condition applied before search and filter (e.g. that status picker). */
  extraFilter?: (r: T) => boolean;
  /** Action buttons at the end of the toolbar. */
  actions?: ReactNode;
  /** Footer text before "Showing N of M"; defaults to "N <noun>s". */
  summary?: ReactNode;
  /** Enables "Select from list", matching pasted lines against this column. */
  selectFromListKey?: keyof T & string;
  onShownChange?: (rows: T[]) => void;
  onCellDoubleClick?: (row: T, key: keyof T & string) => void;
  cellClass?: (row: T, key: keyof T & string) => string | undefined;
  rowClass?: (row: T) => string | undefined;
  /** Replaces a cell's content when it returns something (e.g. an input while the row is being edited). */
  renderCell?: (row: T, key: keyof T & string) => ReactNode | undefined;
  /** Adds a last column of per-row buttons. */
  rowActions?: (row: T) => ReactNode;
  /** Title (tooltip) for a cell. */
  cellTitle?: (row: T, key: keyof T & string) => string | undefined;
  /** Accessible name for a row's checkbox; defaults to the first column's value. */
  rowLabel?: (row: T) => string;
  initialSort?: { key: keyof T & string; dir: SortDir };
  /** "/" focuses this table's search box (only one table per screen should claim it). */
  slashFocus?: boolean;
};

const VIRTUAL_AFTER = 300;
const ROW_PX = 35;
const WINDOW = 60;

export function DataTable<T>(p: Props<T>) {
  const { rows, columns, rowId, selected, onSelected, feedback } = p;
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Group>(emptyGroup);
  const [editorOpen, setEditorOpen] = useState(false);
  const [colsOpen, setColsOpen] = useState(false);
  const [listOpen, setListOpen] = useState(false);
  const [listText, setListText] = useState("");
  useEscape(listOpen, useCallback(() => setListOpen(false), []));
  const [notFound, setNotFound] = useState<string[]>([]);
  const [hidden, setHidden] = useState(() => new Set(columns.filter((c) => c.hidden).map((c) => c.key)));
  const [groupBy, setGroupBy] = useState("");
  const [rowFilterOpen, setRowFilterOpen] = useState(false);
  const [rowFilter, setRowFilter] = useState<Record<string, string>>({});
  const [sort, setSort] = useState<{ key: string; dir: SortDir }>(p.initialSort ?? { key: columns[0]!.key, dir: "asc" });
  const [scrollTop, setScrollTop] = useState(0);
  const search = useRef<HTMLInputElement>(null);

  const visible = columns.filter((c) => !hidden.has(c.key));
  const kinds = useMemo(() => Object.fromEntries(columns.map((c) => [c.key, c.kind])), [columns]);
  const conditions = countConditions(filter);
  const cell = (r: T, k: string) => (r as Record<string, unknown>)[k];

  const shown = useMemo(() => {
    const keys = visible.map((c) => c.key) as (keyof T)[];
    const filtered = rows.filter(
      (r) =>
        (!p.extraFilter || p.extraFilter(r)) &&
        matchesSearch(r, query, keys) &&
        Object.entries(rowFilter).every(([k, v]) => !v.trim() || String(cell(r, k) ?? "").toLowerCase().includes(v.trim().toLowerCase())) &&
        evaluate(filter, r as Record<string, unknown>, kinds),
    );
    const sorted = sortRows(filtered, sort.key as keyof T, sort.dir);
    return groupBy ? sortRows(sorted, groupBy as keyof T, "asc") : sorted;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, query, filter, sort, groupBy, rowFilter, p.extraFilter, hidden]);

  const onShown = p.onShownChange;
  useEffect(() => onShown?.(shown), [shown, onShown]);

  useEffect(() => {
    if (!p.slashFocus && p.slashFocus !== undefined) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.key !== "/" || (t && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      e.preventDefault();
      search.current?.focus();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [p.slashFocus]);

  type Item = { group: string; count: number } | { row: T };
  const items: Item[] = useMemo(() => {
    if (!groupBy) return shown.map((row) => ({ row }));
    const out: Item[] = [];
    let current: string | null = null;
    for (const row of shown) {
      const g = String(cell(row, groupBy) ?? "");
      if (g !== current) {
        out.push({ group: g, count: shown.filter((r) => String(cell(r, groupBy) ?? "") === g).length });
        current = g;
      }
      out.push({ row });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown, groupBy]);

  const virtual = items.length > VIRTUAL_AFTER;
  const start = virtual ? Math.max(0, Math.floor(scrollTop / ROW_PX) - 10) : 0;
  const end = virtual ? Math.min(items.length, start + WINDOW) : items.length;

  const allShownSelected = shown.length > 0 && shown.every((r) => selected.has(rowId(r)));
  const selectAllShown = (on: boolean) => {
    const n = new Set(selected);
    for (const r of shown) {
      if (on) n.add(rowId(r));
      else n.delete(rowId(r));
    }
    onSelected(n);
  };
  const toggle = (id: string) => {
    const n = new Set(selected);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    onSelected(n);
  };

  const targets = selected.size > 0 ? shown.filter((r) => selected.has(rowId(r))) : shown;
  const exportRows = () => targets.map((r) => visible.map((c) => String(cell(r, c.key) ?? "")));
  const header = visible.map((c) => c.label);
  const stamp = () => new Date().toISOString().slice(0, 10);
  const plural = (n: number) => `${n} ${p.noun}${n === 1 ? "" : "s"}`;

  function selectFromList() {
    const key = p.selectFromListKey!;
    const wanted = listText.split(/[\r\n,\s]+/).map((s) => s.trim().toLowerCase()).filter(Boolean);
    const byValue = new Map<string, T[]>();
    for (const r of rows) {
      const v = String(cell(r, key) ?? "").toLowerCase();
      byValue.set(v, [...(byValue.get(v) ?? []), r]);
    }
    const n = new Set<string>();
    const missing: string[] = [];
    for (const w of wanted) {
      const hit = byValue.get(w);
      if (hit) for (const r of hit) n.add(rowId(r));
      else missing.push(w);
    }
    onSelected(n);
    setNotFound(missing);
    setListOpen(false);
  }

  const total = rows.length;
  return (
    <div className="datatable">
      <div className="row toolbar">
        <input ref={search} type="text" className="grow" placeholder={p.searchPlaceholder} aria-label={p.searchPlaceholder} value={query} onChange={(e) => setQuery(e.target.value)} />
        {p.filters}
        <button className={`btn${conditions ? " on" : ""}`} onClick={() => setEditorOpen((o) => !o)}><Icon name="filter" /> {conditions ? `Filter (${conditions})` : "Filter"}</button>
        <button className={`btn${rowFilterOpen ? " on" : ""}`} onClick={() => { setRowFilterOpen((o) => !o); setRowFilter({}); }}>Filter row</button>
        <select aria-label="Group by" value={groupBy} onChange={(e) => setGroupBy(e.target.value)}>
          <option value="">No grouping</option>
          {visible.map((c) => <option key={c.key} value={c.key}>Group by {c.label}</option>)}
        </select>
        <button className="btn" onClick={() => setColsOpen((o) => !o)}><Icon name="columns" /> Columns</button>
        {p.selectFromListKey && <button className="btn" onClick={() => setListOpen((o) => !o)}>Select from list</button>}
        <button className={`btn${feedback.done("tcopy") ? " done" : ""}`} disabled={targets.length === 0} onClick={async () =>
          (await copyText(toTsv([header, ...exportRows()])))
            ? feedback.show("tcopy", `Copied ${plural(targets.length)}.`)
            : feedback.show("tcopy", "Could not copy: your browser blocked the clipboard.", false)}>
          {feedback.done("tcopy") ? "✓ Copied" : <><Icon name="copy" /> Copy</>}
        </button>
        <button className={`btn w-csv${feedback.done("csv") ? " done" : ""}`} disabled={targets.length === 0} onClick={() => {
          downloadText(`cfbm-${p.exportName}-${stamp()}.csv`, toCsv(header, exportRows()));
          feedback.show("csv", `Downloaded a CSV of ${plural(targets.length)}.`);
        }}>
          {feedback.done("csv") ? "✓ Downloaded" : <><Icon name="download" /> Export CSV</>}
        </button>
        <button className={`btn${feedback.done("xlsx") ? " done" : ""}`} disabled={targets.length === 0} onClick={() => {
          const bytes = toXlsx(header, exportRows());
          const url = URL.createObjectURL(new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
          const a = document.createElement("a");
          a.href = url;
          a.download = `cfbm-${p.exportName}-${stamp()}.xlsx`;
          a.click();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
          feedback.show("xlsx", `Downloaded an Excel file of ${plural(targets.length)}.`);
        }}>
          {feedback.done("xlsx") ? "✓ Downloaded" : <><Icon name="download" /> Export Excel</>}
        </button>
        {p.actions}
      </div>
      <FlashMessage flash={feedback.flash} />

      {editorOpen && <FilterEditor value={filter} onChange={setFilter} columns={columns} onClose={() => setEditorOpen(false)} />}
      {colsOpen && (
        <div className="panel row" role="group" aria-label="Columns">
          {columns.map((c) => (
            <label key={c.key} className="row">
              <input type="checkbox" checked={!hidden.has(c.key)} onChange={() => setHidden((h) => {
                const n = new Set(h);
                if (n.has(c.key)) n.delete(c.key);
                else n.add(c.key);
                return n;
              })} />{c.label}
            </label>
          ))}
        </div>
      )}
      {listOpen && (
        <div className="panel" role="dialog" aria-label="Select from list">
          <label className="f" htmlFor="sel-list">One per line</label>
          <textarea id="sel-list" className="full m" rows={5} value={listText} onChange={(e) => setListText(e.target.value)} />
          <div className="row actions">
            <button className="btn primary" onClick={selectFromList}>Select these</button>
            <button className="btn link" onClick={() => setListOpen(false)}>Cancel</button>
          </div>
        </div>
      )}
      {notFound.length > 0 && (
        <p className="note warntext">Not found: {notFound.slice(0, 20).join(", ")}{notFound.length > 20 ? ` and ${notFound.length - 20} more` : ""}</p>
      )}

      <div className={`tablewrap${virtual ? " virtual" : ""}`} onScroll={virtual ? (e) => setScrollTop(e.currentTarget.scrollTop) : undefined}>
        <table tabIndex={0} onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
            e.preventDefault();
            selectAllShown(true);
          }
        }}>
          <thead>
            <tr>
              <th><input type="checkbox" aria-label="Select all shown" checked={allShownSelected} onChange={() => selectAllShown(!allShownSelected)} /></th>
              {visible.map((c) => (
                <th key={c.key} aria-sort={sort.key === c.key ? (sort.dir === "asc" ? "ascending" : "descending") : undefined}>
                  <button className="sort" onClick={() => setSort((s) => ({ key: c.key, dir: s.key === c.key && s.dir === "asc" ? "desc" : "asc" }))}>
                    {c.label}{sort.key === c.key ? (sort.dir === "asc" ? " ▲" : " ▼") : ""}
                  </button>
                </th>
              ))}
              {p.rowActions && <th><span className="sr-only">Actions</span></th>}
            </tr>
            {rowFilterOpen && (
              <tr className="filterrow">
                <th />
                {visible.map((c) => (
                  <th key={c.key}>
                    <input type="text" aria-label={`Filter ${c.label}`} value={rowFilter[c.key] ?? ""} onChange={(e) => setRowFilter((f) => ({ ...f, [c.key]: e.target.value }))} />
                  </th>
                ))}
                {p.rowActions && <th />}
              </tr>
            )}
          </thead>
          <tbody>
            {start > 0 && <tr style={{ height: start * ROW_PX }} aria-hidden="true" />}
            {items.slice(start, end).map((it) =>
              "group" in it ? (
                <tr key={`g:${it.group}`} className="grouprow"><td colSpan={visible.length + (p.rowActions ? 2 : 1)}>{it.group || "(blank)"} ({it.count})</td></tr>
              ) : (
                <tr key={rowId(it.row)} className={p.rowClass?.(it.row)}>
                  <td><input type="checkbox" aria-label={`Select ${p.rowLabel ? p.rowLabel(it.row) : String(cell(it.row, columns[0]!.key))}`} checked={selected.has(rowId(it.row))} onChange={() => toggle(rowId(it.row))} /></td>
                  {visible.map((c) => (
                    <td key={c.key} className={[c.mono ? "m" : "", p.cellClass?.(it.row, c.key) ?? ""].join(" ").trim() || undefined}
                      title={p.cellTitle?.(it.row, c.key)}
                      onDoubleClick={p.onCellDoubleClick ? () => p.onCellDoubleClick!(it.row, c.key) : undefined}>
                      {p.renderCell?.(it.row, c.key) ?? (c.render ? c.render(it.row) : String(cell(it.row, c.key) ?? ""))}
                    </td>
                  ))}
                  {p.rowActions && <td className="rowactions">{p.rowActions(it.row)}</td>}
                </tr>
              ),
            )}
            {end < items.length && <tr style={{ height: (items.length - end) * ROW_PX }} aria-hidden="true" />}
          </tbody>
        </table>
      </div>
      <p className="note" role="status">
        {p.summary ?? plural(total)}
        {shown.length !== total && ` · Showing ${shown.length} of ${total}`}
        {selected.size > 0 && ` · ${selected.size} selected`}
      </p>
    </div>
  );
}
