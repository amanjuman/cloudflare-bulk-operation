import { useCallback, useEffect, useMemo, useState } from "react";
import { Icon, Spinner } from "./icons";
import { ApiError, apiFetch, type Account } from "../lib/api";
import type { Credentials } from "../lib/credentials";
import { listAllDomains, statusGroup, type Domain, type StatusGroup } from "../lib/domains";
import { copyText, useFlash } from "../lib/useFlash";
import { useRunner } from "../lib/useRunner";
import { AddDomains } from "./AddDomains";
import { DataTable, type Column } from "./DataTable";
import { RemoveDomains } from "./RemoveDomains";
import { RunView } from "./RunView";

type Props = {
  accounts: Account[];
  credentials: Credentials;
  /** Open straight into Add domains (its own menu entry). */
  startAdding?: boolean;
  onAddClosed?: () => void;
};

const PILL: Record<StatusGroup, string> = { active: "ok", pending: "warnp", other: "info" };
type BulkAction = { label: string; verb: string; group: string; path: (zone: string) => string; body: Record<string, unknown> };
const setting = (group: string, name: string, title: string, values: [string, string][]): [string, BulkAction][] =>
  values.map(([value, shown]) => [`${name}:${value}`, { label: `${title}: ${shown}`, verb: `Set ${title} to ${shown} for`, group, path: (z) => `/api/zones/${z}/settings/${name}`, body: { value } }]);
/** Bulk actions in the "With selected…" menu; each is one fixed Cloudflare call per domain. */
const BULK: Record<string, BulkAction> = Object.fromEntries([
  ["pause", { label: "Pause Cloudflare", verb: "Pause", group: "Domain", path: (z: string) => `/api/zones/${z}`, body: { paused: true } }],
  ["unpause", { label: "Unpause Cloudflare", verb: "Unpause", group: "Domain", path: (z: string) => `/api/zones/${z}`, body: { paused: false } }],
  ...setting("Domain", "development_mode", "Development mode", [["on", "on"], ["off", "off"]]),
]);
type Bulk = string;

const COLUMNS: Column<Domain>[] = [
  { key: "name", label: "Domain", kind: "text" },
  { key: "status", label: "Status", kind: "choice", choices: ["active", "pending", "initializing", "moved", "deleted", "read only"],
    render: (d) => <span className={`pill ${PILL[statusGroup(d.status)]}`}>{d.status}</span> },
  { key: "plan", label: "Plan", kind: "text" },
  { key: "ns1", label: "Nameserver 1", kind: "text", mono: true },
  { key: "ns2", label: "Nameserver 2", kind: "text", mono: true },
  { key: "account", label: "Account", kind: "text" },
  { key: "added", label: "Added", kind: "date" },
  { key: "paused", label: "Paused", kind: "bool", hidden: true, render: (d) => (d.paused ? "yes" : "no") },
  { key: "devMode", label: "Development mode", kind: "choice", choices: ["on", "off"], hidden: true },
  { key: "modified", label: "Modified", kind: "date", hidden: true },
  { key: "id", label: "Zone ID", kind: "text", hidden: true, mono: true },
  { key: "accountId", label: "Account ID", kind: "text", hidden: true, mono: true },
];


export function DomainsTab({ accounts, credentials, startAdding = false, onAddClosed }: Props) {
  const [load, setLoad] = useState(0);
  const [rows, setRows] = useState<Domain[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<"all" | StatusGroup>("all");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [shown, setShown] = useState<Domain[]>([]);
  const [adding, setAdding] = useState(startAdding);
  const [removing, setRemoving] = useState<Domain[] | null>(null);
  const [bulk, setBulk] = useState<{ action: Bulk; domains: Domain[] } | null>(null);
  const feedback = useFlash();
  const run = useRunner();
  const existing = useMemo(() => new Set((rows ?? []).map((d) => d.name)), [rows]);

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

  const statusFilter = useCallback((d: Domain) => status === "all" || statusGroup(d.status) === status, [status]);
  const counts = useMemo(() => {
    const c = { active: 0, pending: 0, other: 0 };
    for (const d of rows ?? []) c[statusGroup(d.status)]++;
    return c;
  }, [rows]);

  const targets = selected.size > 0 ? shown.filter((d) => selected.has(d.id)) : shown;
  const plural = (n: number) => `${n} domain${n === 1 ? "" : "s"}`;
  const reload = () => setLoad((n) => n + 1);

  async function copyNameservers() {
    const text = targets.map((d) => [d.name, ...d.nameservers].join("\t")).join("\n");
    if (await copyText(text)) feedback.show("copy", `Copied nameservers for ${plural(targets.length)}.`);
    else feedback.show("copy", "Could not copy: your browser blocked the clipboard.", false);
  }

  function startBulk(action: Bulk, domains: Domain[]) {
    void run.start(
      domains.map((d) => ({
        id: d.id,
        label: d.name,
        group: BULK[action]!.label,
        run: () =>
          apiFetch("PATCH", BULK[action]!.path(d.id), { body: BULK[action]!.body, credentials }),
      })),
    );
  }

  if (removing) {
    return <RemoveDomains domains={removing} credentials={credentials} onClose={() => { setRemoving(null); setSelected(new Set()); reload(); }} />;
  }
  if (adding) {
    return <AddDomains accounts={accounts} credentials={credentials} existing={existing} known={rows ?? []} onClose={() => { setAdding(false); reload(); onAddClosed?.(); }} />;
  }
  if (bulk) {
    return (
      <main>
        <h1>{BULK[bulk.action]!.label}</h1>
        {run.state ? (
          <RunView state={run.state} controls={run.controls} closeLabel="Back to domains" onClose={() => { run.clear(); setBulk(null); reload(); }} />
        ) : (
          <div className="panel">
            <p>{BULK[bulk.action]!.verb} these {plural(bulk.domains.length)}:</p>
            <p className="m wrap">{bulk.domains.map((d) => d.name).join(", ")}</p>
            <div className="row actions">
              <button className="btn primary" onClick={() => startBulk(bulk.action, bulk.domains)}>Confirm: {BULK[bulk.action]!.label} ({bulk.domains.length})</button>
              <button className="btn link" onClick={() => setBulk(null)}>Cancel</button>
            </div>
          </div>
        )}
      </main>
    );
  }

  const total = rows?.length ?? 0;
  const loading = rows === null && !error;
  return (
    <main>
      <div className="pagehead">
        <div className="grow">
          <h1>Domains</h1>
          <p className="sub">Every domain across {accounts.length === 1 ? accounts[0]!.name : `${accounts.length} accounts`}. Select some for bulk actions or removal. SSL/TLS settings have their own page in the menu.</p>
        </div>
        <button className="btn primary" onClick={() => setAdding(true)}><Icon name="plus" /> Add domains</button>
      </div>
      {error ? (
        <>
          <div className="row toolbar"><button className="btn" onClick={reload}>Refresh</button></div>
          <div className="alert" role="alert"><strong>Could not load domains.</strong><div className="m">{error}</div></div>
        </>
      ) : loading ? (
        <p className="sub" role="status"><Spinner /> Loading domains…</p>
      ) : total === 0 ? (
        <>
          <div className="row toolbar">
            <button className="btn" onClick={reload}>Refresh</button>
          </div>
          <div className="panel empty">No domains in {accounts.length === 1 ? accounts[0]!.name : "these accounts"} yet.</div>
        </>
      ) : (
        <DataTable
          rows={rows!}
          columns={COLUMNS}
          rowId={(d) => d.id}
          selected={selected}
          onSelected={setSelected}
          noun="domain"
          searchPlaceholder="Search domains"
          exportName="domains"
          feedback={feedback}
          selectFromListKey="name"
          onShownChange={setShown}
          extraFilter={statusFilter}
          slashFocus
          filters={
            <select aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>
              <option value="all">All statuses</option>
              <option value="active">Active</option>
              <option value="pending">Pending</option>
              <option value="other">Other</option>
            </select>
          }
          actions={
            <>
              <button className="btn" onClick={reload}><Icon name="refresh" /> Refresh</button>
              <button className={`btn w-copy${feedback.done("copy") ? " done" : ""}`} onClick={copyNameservers} disabled={targets.length === 0}>
                {feedback.done("copy") ? "✓ Copied" : "Copy nameservers"}
              </button>
              {selected.size > 0 && (
                <>
                  <select aria-label="With selected" value="" onChange={(e) => e.target.value && setBulk({ action: e.target.value as Bulk, domains: rows!.filter((d) => selected.has(d.id)) })}>
                    <option value="">With selected…</option>
                    {[...new Set(Object.values(BULK).map((b) => b.group))].map((g) => (
                      <optgroup key={g} label={g}>
                        {Object.entries(BULK).filter(([, b]) => b.group === g).map(([k, b]) => <option key={k} value={k}>{b.label}</option>)}
                      </optgroup>
                    ))}
                  </select>
                  <button className="btn danger" onClick={() => setRemoving(rows!.filter((d) => selected.has(d.id)))}><Icon name="trash" /> Remove selected ({selected.size})</button>
                </>
              )}
              </>
          }
          summary={`${total} domains · ${counts.active} active · ${counts.pending} pending · ${counts.other} other`}
        />
      )}
    </main>
  );
}
