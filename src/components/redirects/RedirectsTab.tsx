import { useEffect, useState } from "react";
import { ApiError, apiFetch, type Account } from "../../lib/api";
import type { Credentials } from "../../lib/credentials";
import { listRecords, type Zone } from "../../lib/dns";
import { listAllDomains, type Domain } from "../../lib/domains";
import {
  copyRuleTo, FIELD_LABEL, hostsFromExpression, loadZoneRules, OP_LABEL, planRedirects, planRules, toRows,
  type Cond, type CondOp, type Field, type PlanItem, type RedirectRow, type Spec, type Status,
} from "../../lib/redirects";
import type { Task } from "../../lib/runner";
import { useFlash } from "../../lib/useFlash";
import { useRunner } from "../../lib/useRunner";
import { DataTable, type Column } from "../DataTable";
import { RunView } from "../RunView";

type Props = { accounts: Account[]; credentials: Credentials };
type Mode = "whole" | "wwwToRoot" | "rootToWww" | "custom";
type Plan = { title: string; items: PlanItem[]; warnings: string[]; deletes: RedirectRow[] };

const PICKER: Column<Domain>[] = [
  { key: "name", label: "Domain", kind: "text" },
  { key: "status", label: "Status", kind: "choice", choices: ["active", "pending", "moved"] },
  { key: "account", label: "Account", kind: "text" },
];
const RULE_COLUMNS: Column<RedirectRow>[] = [
  { key: "domain", label: "Domain", kind: "text" },
  { key: "from", label: "From (condition)", kind: "text", mono: true },
  { key: "to", label: "To", kind: "text", mono: true },
  { key: "status", label: "Type", kind: "number" },
  { key: "enabled", label: "Enabled", kind: "bool", render: (r) => (r.enabled ? "yes" : "no") },
  { key: "madeBy", label: "Made by", kind: "choice", choices: ["this app", "elsewhere"] },
];
const PLACEHOLDER = { type: "A", content: "192.0.2.1", ttl: 1, proxied: true };

export function RedirectsTab({ accounts, credentials }: Props) {
  const [domains, setDomains] = useState<Domain[] | null>(null);
  const [error, setError] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [mode, setMode] = useState<Mode>("whole");
  const [target, setTarget] = useState("");
  const [status, setStatus] = useState<Status>(301);
  const [keepPath, setKeepPath] = useState(true);
  const [includeWww, setIncludeWww] = useState(true);
  const [preserveQuery, setPreserveQuery] = useState(true);
  const [conds, setConds] = useState<Cond[]>([{ join: "and", field: "host", op: "eq", value: "@" }]);
  const [existingPolicy, setExistingPolicy] = useState<"replace" | "skip" | "add">("replace");
  const [placeholders, setPlaceholders] = useState(true);
  const [rows, setRows] = useState<RedirectRow[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState("");
  const [plan, setPlan] = useState<Plan | null>(null);
  const [view, setView] = useState<"work" | "run">("work");
  const pickerFeedback = useFlash();
  const feedback = useFlash();
  const run = useRunner();

  useEffect(() => {
    listAllDomains(accounts, credentials).then(setDomains, (e) => setError(e instanceof ApiError ? e.cloudflareMessage : String(e)));
  }, [accounts, credentials]);

  const zones: Zone[] = (domains ?? []).filter((d) => picked.has(d.id)).map(({ id, name }) => ({ id, name }));
  const spec = (): Spec =>
    mode === "whole" ? { kind: "whole", target, status, keepPath, includeWww }
      : mode === "custom" ? { kind: "custom", conditions: conds, target, status, preserveQuery }
        : { kind: mode, status };
  const pathClash = mode === "whole" && keepPath && /[?#]/.test(target);
  const specReady = mode === "wwwToRoot" || mode === "rootToWww" || (/^https?:\/\/\S+$/i.test(target.trim()) && !pathClash && (mode === "whole" || conds.every((c) => c.value.trim())));

  async function withBusy<T>(label: string, fn: () => Promise<T>): Promise<T | undefined> {
    setBusy(label);
    try {
      return await fn();
    } catch (e) {
      feedback.show("err", e instanceof ApiError ? e.cloudflareMessage : String(e), false);
      return undefined;
    } finally {
      setBusy("");
    }
  }

  async function preview() {
    await withBusy("Checking the picked domains…", async () => {
      const existing = await loadZoneRules(zones, credentials);
      const records = await listRecords(zones, credentials);
      const p = planRedirects(spec(), zones, existing, records, { existing: existingPolicy, placeholders });
      setPlan({ title: "Preview redirects", ...p, deletes: [] });
    });
  }

  async function loadRedirects() {
    await withBusy("Loading redirects…", async () => {
      setRows(toRows(zones, await loadZoneRules(zones, credentials)));
      setSelected(new Set());
    });
  }

  async function previewCopy(row: RedirectRow) {
    const targets = zones.filter((z) => z.id !== row.zoneId);
    await withBusy("Checking the target domains…", async () => {
      const existing = await loadZoneRules(targets, credentials);
      const records = await listRecords(targets, credentials);
      const p = planRules((z) => copyRuleTo(row.rule, row.domain, z.name), (z) => hostsFromExpression(copyRuleTo(row.rule, row.domain, z.name).expression),
        targets, existing, records, { existing: existingPolicy, placeholders });
      setPlan({ title: `Copy the ${row.domain} redirect to ${targets.length} domains`, ...p, deletes: [] });
    });
  }

  function apply(p: Plan) {
    const base = (z: string) => `/api/zones/${z}`;
    const tasks: Task[] = [
      ...p.deletes.map((r) => ({
        id: `del:${r.id}`, label: `${r.domain}: ${r.from}`, group: "Deleted",
        run: () => apiFetch("DELETE", `${base(r.zoneId)}/redirects/${r.rulesetId}/rules/${r.ruleId}`, { credentials }),
      })),
      ...p.items.filter((i) => i.action !== "skip").map((i, n): Task => ({
        id: `${n}:${i.zoneId}:${i.action}`,
        label: i.action === "placeholder" ? `${i.domain}: proxied A record for ${i.host}` : `${i.domain}: ${i.rule.expression}`,
        group: i.action === "placeholder" ? "DNS placeholders" : i.action === "replace" ? "Replaced" : "Created",
        retry: i.action === "replace" ? "all" : "rateLimit",
        run: () => {
          if (i.action === "placeholder") return apiFetch("POST", `${base(i.zoneId)}/dns_records`, { body: { ...PLACEHOLDER, name: i.host }, credentials });
          if (i.action === "init") return apiFetch("POST", `${base(i.zoneId)}/redirects/init`, { body: i.rule, credentials });
          if (i.action === "add") return apiFetch("POST", `${base(i.zoneId)}/redirects/${i.rulesetId}/rules`, { body: i.rule, credentials });
          if (i.action === "replace") return apiFetch("PATCH", `${base(i.zoneId)}/redirects/${i.rulesetId}/rules/${i.ruleId}`, { body: i.rule, credentials });
          return Promise.resolve();
        },
      })),
    ];
    setPlan(null);
    setView("run");
    void run.start(tasks);
  }

  if (view === "run" && run.state) {
    return (
      <main>
        <h1>Applying redirect changes</h1>
        <RunView state={run.state} controls={run.controls} closeLabel="Back to redirects" onClose={() => { setView("work"); if (rows) void loadRedirects(); }} />
      </main>
    );
  }

  if (plan) {
    const active = plan.items.filter((i) => i.action !== "skip");
    const count = active.length + plan.deletes.length;
    return (
      <main>
        <h1>{plan.title}</h1>
        <p className="sub">Nothing has been sent yet.</p>
        {plan.warnings.length > 0 && <div className="panel warnbox">{plan.warnings.map((w) => <div key={w}>{w}</div>)}</div>}
        <div className="tablewrap">
          <table aria-label="Redirect preview">
            <thead><tr><th>Domain</th><th>Action</th><th>Detail</th></tr></thead>
            <tbody>
              {plan.deletes.map((r) => <tr key={r.id}><td>{r.domain}</td><td>Delete rule</td><td className="m wrap">{r.from} → {r.to}</td></tr>)}
              {plan.items.map((i, n) => (
                <tr key={n}>
                  <td>{i.domain}</td>
                  <td>{i.action === "placeholder" ? "Add DNS placeholder" : i.action === "init" || i.action === "add" ? "Create rule" : i.action === "replace" ? "Replace rule" : "Skip"}</td>
                  <td className="m wrap">
                    {i.action === "placeholder" ? `A ${i.host} 192.0.2.1 (proxied)`
                      : i.action === "skip" ? i.reason
                        : `${i.rule.expression} → ${i.rule.action_parameters.from_value.target_url.value ?? i.rule.action_parameters.from_value.target_url.expression} (${i.rule.action_parameters.from_value.status_code})${i.action === "replace" ? ` · replaces "${i.before}"` : ""}`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="row actions">
          <button className="btn primary" disabled={count === 0} onClick={() => apply(plan)}>Apply {count} changes</button>
          <button className="btn link" onClick={() => setPlan(null)}>Back</button>
        </div>
      </main>
    );
  }

  const selectedRows = (rows ?? []).filter((r) => selected.has(r.id));
  return (
    <main>
      <div className="pagehead"><div className="grow"><h1>Redirects</h1><p className="sub">Cloudflare Redirect Rules for many domains at once · previewed before anything is sent</p></div>{run.state && <button className="btn link" onClick={() => setView("run")}>Last results</button>}</div>
      {busy && <p className="sub" role="status">{busy}</p>}
      <section className="panel">
        <strong>1. Pick domains ({picked.size} picked)</strong>
        {error ? <div className="alert" role="alert">{error}</div> : domains === null ? <p className="sub">Loading domains…</p> : (
          <DataTable rows={domains} columns={PICKER} rowId={(d) => d.id} selected={picked} onSelected={setPicked} noun="domain"
            searchPlaceholder="Search domains to pick" exportName="redirect-domains" feedback={pickerFeedback} selectFromListKey="name" slashFocus />
        )}
      </section>

      <section className="panel" aria-label="Redirect builder">
        <strong>2. Choose what to do</strong>
        <div className="seg" role="radiogroup" aria-label="Redirect kind">
          {([["whole", "Whole domain to a URL"], ["wwwToRoot", "www → root"], ["rootToWww", "root → www"], ["custom", "Custom"]] as [Mode, string][]).map(([m, l]) => (
            <button key={m} type="button" role="radio" aria-checked={mode === m} className={mode === m ? "on" : ""} onClick={() => setMode(m)}>{l}</button>
          ))}
        </div>
        {mode === "custom" && (
          <div className="conds">
            {conds.map((c, i) => (
              <div className="row" key={i}>
                {i === 0 ? <span className="note w-join">When</span> : (
                  <select aria-label={`Join ${i + 1}`} className="w-join" value={c.join} onChange={(e) => setConds(conds.map((x, j) => (j === i ? { ...x, join: e.target.value as "and" | "or" } : x)))}>
                    <option value="and">AND</option><option value="or">OR</option>
                  </select>
                )}
                <select aria-label={`Field ${i + 1}`} value={c.field} onChange={(e) => setConds(conds.map((x, j) => (j === i ? { ...x, field: e.target.value as Field } : x)))}>
                  {(Object.keys(FIELD_LABEL) as Field[]).map((f) => <option key={f} value={f}>{FIELD_LABEL[f]}</option>)}
                </select>
                <select aria-label={`Operator ${i + 1}`} value={c.op} onChange={(e) => setConds(conds.map((x, j) => (j === i ? { ...x, op: e.target.value as CondOp } : x)))}>
                  {(Object.keys(OP_LABEL) as CondOp[]).map((o) => <option key={o} value={o}>{OP_LABEL[o]}</option>)}
                </select>
                <input aria-label={`Value ${i + 1}`} className="grow m" value={c.value} onChange={(e) => setConds(conds.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))} />
                {conds.length > 1 && <button className="btn link" aria-label={`Remove condition ${i + 1}`} onClick={() => setConds(conds.filter((_, j) => j !== i))}>✕</button>}
              </div>
            ))}
            <button className="btn" onClick={() => setConds([...conds, { join: "and", field: "path", op: "eq", value: "" }])}>+ Condition</button>
            <p className="note">@ stands for the domain. AND binds tighter than OR, as in Cloudflare's rules.</p>
          </div>
        )}
        {(mode === "whole" || mode === "custom") && (
          <>
            <label className="f" htmlFor="rd-target">Target URL (@ is replaced by the domain)</label>
            <input id="rd-target" className="full m" placeholder="https://new-site.example" value={target} onChange={(e) => setTarget(e.target.value)} />
            {pathClash && <p className="note warntext">With "Keep path and query" the target cannot contain ? or #, because the visitor's path is added after it.</p>}
          </>
        )}
        <div className="row">
          <select aria-label="Redirect type" value={status} onChange={(e) => setStatus(Number(e.target.value) as Status)}>
            <option value={301}>301 permanent</option><option value={302}>302 temporary</option><option value={307}>307 temporary (keep method)</option><option value={308}>308 permanent (keep method)</option>
          </select>
          {mode === "whole" && <label className="row"><input type="checkbox" checked={keepPath} onChange={(e) => setKeepPath(e.target.checked)} /> Keep path and query</label>}
          {mode === "whole" && <label className="row"><input type="checkbox" checked={includeWww} onChange={(e) => setIncludeWww(e.target.checked)} /> Include www</label>}
          {mode === "custom" && <label className="row"><input type="checkbox" checked={preserveQuery} onChange={(e) => setPreserveQuery(e.target.checked)} /> Keep query string</label>}
        </div>
        <div className="row">
          <label className="row">If a redirect already exists for the same source:
            <select aria-label="Existing redirect" value={existingPolicy} onChange={(e) => setExistingPolicy(e.target.value as typeof existingPolicy)}>
              <option value="replace">Replace it</option><option value="skip">Skip the domain</option><option value="add">Add as a new rule</option>
            </select>
          </label>
        </div>
        <label className="row check"><input type="checkbox" checked={placeholders} onChange={(e) => setPlaceholders(e.target.checked)} /> Create placeholder proxied DNS records where missing</label>
        <button className="btn primary" disabled={zones.length === 0 || !specReady || !!busy} onClick={() => void preview()}>Preview for {zones.length} domains</button>
      </section>

      <section className="panel">
        <div className="row"><strong className="grow">Existing redirects</strong>
          <button className="btn" disabled={zones.length === 0 || !!busy} onClick={() => void loadRedirects()}>Load redirects ({zones.length})</button>
        </div>
        {rows && (
          <DataTable rows={rows} columns={RULE_COLUMNS} rowId={(r) => r.id} selected={selected} onSelected={setSelected} noun="redirect"
            searchPlaceholder="Search redirects" exportName="redirects" feedback={feedback} slashFocus={false} rowLabel={(r) => `${r.domain} ${r.from}`}
            actions={
              <>
                <button className="btn" disabled={selectedRows.length !== 1 || zones.length < 2} title="Copies the selected rule to the other picked domains"
                  onClick={() => void previewCopy(selectedRows[0]!)}>Copy to other domains</button>
                <button className="btn danger" disabled={selectedRows.length === 0} onClick={() => setPlan({ title: "Delete redirects", items: [], warnings: [], deletes: selectedRows })}>
                  Delete selected ({selectedRows.length})
                </button>
              </>
            } />
        )}
      </section>
    </main>
  );
}
