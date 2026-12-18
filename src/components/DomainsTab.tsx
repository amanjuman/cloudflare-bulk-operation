import { useEffect, useMemo, useState } from "react";
import { ApiError, type Account } from "../lib/api";
import type { Credentials } from "../lib/credentials";
import { downloadText, toCsv } from "../lib/csv";
import { listAllDomains, statusGroup, type Domain, type StatusGroup } from "../lib/domains";
import { matchesSearch, sortRows, type SortDir } from "../lib/table";
import { copyText, useFlash } from "../lib/useFlash";
import { AddDomains } from "./AddDomains";
import { FlashMessage } from "./FlashMessage";
import { RemoveDomains } from "./RemoveDomains";

type Props = { accounts: Account[]; credentials: Credentials };
type SortKey = "name" | "status" | "plan" | "ns1" | "ns2" | "account" | "added";

const COLUMNS: [SortKey, string][] = [
  ["name", "Domain"],
  ["status", "Status"],
  ["plan", "Plan"],
  ["ns1", "Nameserver 1"],
  ["ns2", "Nameserver 2"],
  ["account", "Account"],
  ["added", "Added"],
];
const PILL: Record<StatusGroup, string> = { active: "ok", pending: "warnp", other: "info" };
const SEARCH_FIELDS: (keyof Domain)[] = ["name", "status", "plan", "ns1", "ns2", "account"];

export function DomainsTab({ accounts, credentials }: Props) {
  const [load, setLoad] = useState(0);
  const [rows, setRows] = useState<Domain[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<"all" | StatusGroup>("all");
  const [sort, setSort] = useState<{ key: SortKey; dir: SortDir }>({ key: "name", dir: "asc" });
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const { flash, show: confirm, done } = useFlash();
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<Domain[] | null>(null);
  const existing = useMemo(() => new Set((rows ?? []).map((d) => d.name)), [rows]);
  const plural = (n: number) => `${n} domain${n === 1 ? "" : "s"}`;

  useEffect(() => {
    let live = true;
    setRows(null);
    setError(null);
    listAllDomains(accounts, credentials).then(
      (r) => {
        if (!live) return;
        setRows(r);
        setSelected((s) => new Set([...s].filter((id) => r.some((d) => d.id === id))));
      },
      (err) => live && setError(err instanceof ApiError ? err.cloudflareMessage : String(err)),
    );
    return () => {
      live = false;
    };
  }, [accounts, credentials, load]);

  const shown = useMemo(() => {
    const filtered = (rows ?? []).filter(
      (d) => (status === "all" || statusGroup(d.status) === status) && matchesSearch(d, query, SEARCH_FIELDS),
    );
    return sortRows(filtered, sort.key, sort.dir);
  }, [rows, query, status, sort]);

  const counts = useMemo(() => {
    const c = { active: 0, pending: 0, other: 0 };
    for (const d of rows ?? []) c[statusGroup(d.status)]++;
    return c;
  }, [rows]);

  const allShownSelected = shown.length > 0 && shown.every((d) => selected.has(d.id));
  const targets = selected.size > 0 ? shown.filter((d) => selected.has(d.id)) : shown;

  function toggle(id: string) {
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  }
  function toggleAllShown() {
    setSelected((s) => {
      const n = new Set(s);
      for (const d of shown) {
        if (allShownSelected) n.delete(d.id);
        else n.add(d.id);
      }
      return n;
    });
  }
  function sortBy(key: SortKey) {
    setSort((s) => ({ key, dir: s.key === key && s.dir === "asc" ? "desc" : "asc" }));
  }
  async function copyNameservers() {
    const text = targets.map((d) => [d.name, ...d.nameservers].join("\t")).join("\n");
    if (await copyText(text)) confirm("copy", `Copied nameservers for ${plural(targets.length)}.`);
    else confirm("copy", "Could not copy: your browser blocked the clipboard.", false);
  }
  function exportCsv() {
    downloadText(
      `cfbm-domains-${new Date().toISOString().slice(0, 10)}.csv`,
      toCsv(
        ["domain", "status", "plan", "nameserver 1", "nameserver 2", "account", "added"],
        targets.map((d) => [d.name, d.status, d.plan, d.ns1, d.ns2, d.account, d.added]),
      ),
    );
    confirm("csv", `Downloaded a CSV of ${plural(targets.length)}.`);
  }

  const total = rows?.length ?? 0;
  if (removing) {
    return (
      <RemoveDomains
        domains={removing}
        credentials={credentials}
        onClose={() => {
          setRemoving(null);
          setSelected(new Set());
          setLoad((n) => n + 1);
        }}
      />
    );
  }
  if (adding) {
    return (
      <AddDomains
        accounts={accounts}
        credentials={credentials}
        existing={existing}
        onClose={() => {
          setAdding(false);
          setLoad((n) => n + 1);
        }}
      />
    );
  }
  return (
    <main>
      <div className="row toolbar">
        <input type="text" className="grow" placeholder="Search domains" aria-label="Search domains" value={query} onChange={(e) => setQuery(e.target.value)} />
        <select aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>
          <option value="all">All statuses</option>
          <option value="active">Active</option>
          <option value="pending">Pending</option>
          <option value="other">Other</option>
        </select>
        <button className="btn" onClick={() => setLoad((n) => n + 1)} disabled={rows === null && !error}>Refresh</button>
        <button className={`btn w-copy${done("copy") ? " done" : ""}`} onClick={copyNameservers} disabled={targets.length === 0}>
          {done("copy") ? "✓ Copied" : "Copy nameservers"}
        </button>
        <button className={`btn w-csv${done("csv") ? " done" : ""}`} onClick={exportCsv} disabled={targets.length === 0}>
          {done("csv") ? "✓ Downloaded" : "Export CSV"}
        </button>
        {selected.size > 0 && (
          <button className="btn danger" onClick={() => setRemoving((rows ?? []).filter((d) => selected.has(d.id)))}>
            Remove selected ({selected.size})
          </button>
        )}
        <button className="btn primary" onClick={() => setAdding(true)} disabled={rows === null && !error}>Add domains</button>
      </div>
      <FlashMessage flash={flash} />

      {error ? (
        <div className="alert" role="alert">
          <strong>Could not load domains.</strong>
          <div className="m">{error}</div>
        </div>
      ) : rows === null ? (
        <p className="sub" role="status">Loading domains…</p>
      ) : total === 0 ? (
        <div className="panel empty">No domains in {accounts.length === 1 ? accounts[0]!.name : "these accounts"} yet.</div>
      ) : (
        <>
          <div className="tablewrap">
            <table>
              <thead>
                <tr>
                  <th>
                    <input type="checkbox" aria-label="Select all shown" checked={allShownSelected} onChange={toggleAllShown} />
                  </th>
                  {COLUMNS.map(([key, label]) => (
                    <th key={key} aria-sort={sort.key === key ? (sort.dir === "asc" ? "ascending" : "descending") : undefined}>
                      <button className="sort" onClick={() => sortBy(key)}>
                        {label}
                        {sort.key === key ? (sort.dir === "asc" ? " ▲" : " ▼") : ""}
                      </button>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {shown.map((d) => (
                  <tr key={d.id}>
                    <td>
                      <input type="checkbox" aria-label={`Select ${d.name}`} checked={selected.has(d.id)} onChange={() => toggle(d.id)} />
                    </td>
                    <td>{d.name}</td>
                    <td><span className={`pill ${PILL[statusGroup(d.status)]}`}>{d.status}</span></td>
                    <td>{d.plan}</td>
                    <td className="m">{d.ns1}</td>
                    <td className="m">{d.ns2}</td>
                    <td>{d.account}</td>
                    <td>{d.added}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="note" role="status">
            {total} domains · {counts.active} active · {counts.pending} pending · {counts.other} other
            {shown.length !== total && ` · Showing ${shown.length} of ${total}`}
            {selected.size > 0 && ` · ${selected.size} selected`}
          </p>
        </>
      )}
    </main>
  );
}
