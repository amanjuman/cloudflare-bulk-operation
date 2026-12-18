import { useCallback, useEffect, useMemo, useState } from "react";
import { ApiError, apiFetch, type Account } from "../lib/api";
import type { Credentials } from "../lib/credentials";
import { listAllDomains, statusGroup, type Domain, type StatusGroup } from "../lib/domains";
import { copyText, useFlash } from "../lib/useFlash";
import { useRunner } from "../lib/useRunner";
import { AddDomains } from "./AddDomains";
import { DataTable, type Column } from "./DataTable";
import { RemoveDomains } from "./RemoveDomains";
import { RunView } from "./RunView";

type Props = { accounts: Account[]; credentials: Credentials };
type Bulk = "pause" | "unpause" | "devOn" | "devOff";

const PILL: Record<StatusGroup, string> = { active: "ok", pending: "warnp", other: "info" };
const BULK: Record<Bulk, { label: string; verb: string }> = {
  pause: { label: "Pause Cloudflare", verb: "Pause" },
  unpause: { label: "Unpause Cloudflare", verb: "Unpause" },
  devOn: { label: "Development mode on", verb: "Turn development mode on for" },
  devOff: { label: "Development mode off", verb: "Turn development mode off for" },
};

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

export function DomainsTab({ accounts, credentials }: Props) {
  const [load, setLoad] = useState(0);
  const [rows, setRows] = useState<Domain[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<"all" | StatusGroup>("all");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [shown, setShown] = useState<Domain[]>([]);
  const [adding, setAdding] = useState(false);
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
        group: BULK[action].label,
        run: () =>
          action === "pause" || action === "unpause"
            ? apiFetch("PATCH", `/api/zones/${d.id}`, { body: { paused: action === "pause" }, credentials })
            : apiFetch("PATCH", `/api/zones/${d.id}/settings/development_mode`, { body: { value: action === "devOn" ? "on" : "off" }, credentials }),
      })),
    );
  }

  if (removing) {
    return <RemoveDomains domains={removing} credentials={credentials} onClose={() => { setRemoving(null); setSelected(new Set()); reload(); }} />;
  }
  if (adding) {
    return <AddDomains accounts={accounts} credentials={credentials} existing={existing} onClose={() => { setAdding(false); reload(); }} />;
  }
  if (bulk) {
    return (
      <main>
        <h1>{BULK[bulk.action].label}</h1>
        {run.state ? (
          <RunView state={run.state} controls={run.controls} closeLabel="Back to domains" onClose={() => { run.clear(); setBulk(null); reload(); }} />
        ) : (
          <div className="panel">
            <p>{BULK[bulk.action].verb} these {plural(bulk.domains.length)}:</p>
            <p className="m wrap">{bulk.domains.map((d) => d.name).join(", ")}</p>
            <div className="row actions">
              <button className="btn primary" onClick={() => startBulk(bulk.action, bulk.domains)}>Confirm: {BULK[bulk.action].label} ({bulk.domains.length})</button>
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
      {error ? (
        <>
          <div className="row toolbar"><button className="btn" onClick={reload}>Refresh</button></div>
          <div className="alert" role="alert"><strong>Could not load domains.</strong><div className="m">{error}</div></div>
        </>
      ) : loading ? (
        <p className="sub" role="status">Loading domains…</p>
      ) : total === 0 ? (
        <>
          <div className="row toolbar">
            <button className="btn" onClick={reload}>Refresh</button>
            <button className="btn primary" onClick={() => setAdding(true)}>Add domains</button>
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
              <button className="btn" onClick={reload}>Refresh</button>
              <button className={`btn w-copy${feedback.done("copy") ? " done" : ""}`} onClick={copyNameservers} disabled={targets.length === 0}>
                {feedback.done("copy") ? "✓ Copied" : "Copy nameservers"}
              </button>
              {selected.size > 0 && (
                <>
                  <select aria-label="With selected" value="" onChange={(e) => e.target.value && setBulk({ action: e.target.value as Bulk, domains: rows!.filter((d) => selected.has(d.id)) })}>
                    <option value="">With selected…</option>
                    {(Object.keys(BULK) as Bulk[]).map((k) => <option key={k} value={k}>{BULK[k].label}</option>)}
                  </select>
                  <button className="btn danger" onClick={() => setRemoving(rows!.filter((d) => selected.has(d.id)))}>Remove selected ({selected.size})</button>
                </>
              )}
              <button className="btn primary" onClick={() => setAdding(true)}>Add domains</button>
            </>
          }
          summary={`${total} domains · ${counts.active} active · ${counts.pending} pending · ${counts.other} other`}
        />
      )}
    </main>
  );
}
