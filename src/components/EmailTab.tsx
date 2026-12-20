import { useEffect, useMemo, useState } from "react";
import { Icon, Spinner } from "./icons";
import { ApiError, type Account } from "../lib/api";
import type { Credentials } from "../lib/credentials";
import { listAllDomains, type Domain } from "../lib/domains";
import {
  blocking, dnsStatus, ensureDns, explain, listSending, onboard, previewSending, sendingId, turnOff,
  type DnsError, type DnsRecordLite, type SendingDomain,
} from "../lib/emailSending";
import { mapPool, withRetry } from "../lib/runner";
import { useFlash } from "../lib/useFlash";
import { useRunner } from "../lib/useRunner";
import { DataTable, type Column } from "./DataTable";
import { RunView } from "./RunView";

type Props = { accounts: Account[]; credentials: Credentials };
type Info = { sending: SendingDomain[]; dns?: string; problems?: string[] } | { error: string };
type Row = { id: string; name: string; sending: string; from: string; dns: string; problems: string; account: string };
type PreviewItem = { zone: Domain; name: string; records: DnsRecordLite[]; problems: string[]; blocked: boolean; already?: true };

const AUTO_READ_MAX = 100;
const SUBDOMAIN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/i;
const DNS_LABEL: Record<string, string> = { ready: "Ready", unconfigured: "Records missing", unlocked: "Ready (unlocked)", misconfigured: "Needs attention" };
/** One line per problem: the routine "record missing" notes are folded into one. */
function previewNotes(errors: DnsError[]): string[] {
  const out = new Set<string>();
  if (errors.some((e) => ["mx.missing", "spf.missing", "dkim.missing"].includes(e.code))) out.add("Cloudflare adds the missing sending records.");
  for (const e of errors) if (!["mx.missing", "spf.missing", "dkim.missing"].includes(e.code)) out.add(explain(e));
  return [...out];
}
const plural = (n: number) => `${n} domain${n === 1 ? "" : "s"}`;

const COLUMNS: Column<Row>[] = [
  { key: "name", label: "Domain", kind: "text" },
  { key: "sending", label: "Sending", kind: "choice", choices: ["On", "Off", "no access"] },
  { key: "from", label: "Sends as", kind: "text" },
  { key: "dns", label: "DNS", kind: "choice", choices: Object.values(DNS_LABEL) },
  { key: "problems", label: "To fix", kind: "text" },
  { key: "account", label: "Account", kind: "text" },
];

export function EmailTab({ accounts, credentials }: Props) {
  const [domains, setDomains] = useState<Domain[] | null>(null);
  const [error, setError] = useState("");
  const [info, setInfo] = useState<Map<string, Info>>(new Map());
  const [reading, setReading] = useState<{ done: number; total: number } | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [visible, setVisible] = useState<Row[]>([]);
  const [from, setFrom] = useState<"apex" | "sub">("apex");
  const [sub, setSub] = useState("");
  const [previewing, setPreviewing] = useState<{ done: number; total: number } | null>(null);
  const [preview, setPreview] = useState<PreviewItem[] | null>(null);
  const [confirm, setConfirm] = useState<{ kind: "off" | "fix"; zones: Domain[] } | null>(null);
  const [heading, setHeading] = useState("");
  const feedback = useFlash();
  const run = useRunner();

  async function readStatus(list: Domain[]) {
    let done = 0;
    setReading({ done, total: list.length });
    await mapPool(list, 4, async (d) => {
      let next: Info;
      try {
        const sending = (await withRetry(() => listSending(d.id, credentials))).filter((s) => s.enabled);
        const mine = sending.find((s) => s.name === d.name) ?? sending[0];
        if (!mine) next = { sending };
        else {
          const s = await withRetry(() => dnsStatus(d.id, sendingId(mine), credentials));
          next = { sending, dns: s.status, problems: s.errors.map(explain) };
        }
      } catch (e) {
        next = { error: e instanceof ApiError && (e.status === 403 || e.code === 10000) ? "no access" : e instanceof Error ? e.message : String(e) };
      }
      setInfo((m) => new Map(m).set(d.id, next));
      setReading({ done: ++done, total: list.length });
    });
    setReading(null);
  }

  useEffect(() => {
    let live = true;
    listAllDomains(accounts, credentials).then(
      (list) => {
        if (!live) return;
        setDomains(list);
        if (list.length <= AUTO_READ_MAX) void readStatus(list);
      },
      (e) => live && setError(e instanceof ApiError ? e.cloudflareMessage : String(e)),
    );
    return () => {
      live = false;
    };
    // Reads once per connection.
  }, [accounts, credentials]);

  const rows: Row[] = useMemo(() => (domains ?? []).map((d) => {
    const i = info.get(d.id);
    const base = { id: d.id, name: d.name, account: d.account };
    if (!i) return { ...base, sending: "…", from: "", dns: "", problems: "" };
    if ("error" in i) return { ...base, sending: i.error === "no access" ? "no access" : "?", from: "", dns: "", problems: i.error === "no access" ? "" : i.error };
    return {
      ...base, sending: i.sending.length ? "On" : "Off", from: i.sending.map((s) => s.name).join(", "),
      dns: i.dns ? DNS_LABEL[i.dns] ?? i.dns : "", problems: (i.problems ?? []).join(" "),
    };
  }), [domains, info]);

  const targets = (domains ?? []).filter((d) => selected.has(d.id));
  const sendingOf = (d: Domain) => { const i = info.get(d.id); return i && !("error" in i) ? i.sending : []; };
  const onTargets = targets.filter((d) => sendingOf(d).length > 0);
  const fixTargets = onTargets.filter((d) => { const i = info.get(d.id); return i && !("error" in i) && i.dns !== "ready" && i.dns !== "unlocked"; });
  const subOk = from === "apex" || SUBDOMAIN.test(sub.trim());
  const nameFor = (d: Domain) => (from === "apex" ? d.name : `${sub.trim().toLowerCase()}.${d.name}`);

  async function makePreview() {
    let done = 0;
    setPreviewing({ done, total: targets.length });
    const items: PreviewItem[] = [];
    await mapPool(targets.map((zone, i) => ({ zone, i })), 4, async ({ zone, i }) => {
      const name = nameFor(zone);
      if (sendingOf(zone).some((s) => s.name === name)) {
        items[i] = { zone, name, records: [], problems: [], blocked: false, already: true };
        setPreviewing({ done: ++done, total: targets.length });
        return;
      }
      try {
        const p = await withRetry(() => previewSending(zone.id, name, credentials));
        items[i] = { zone, name, records: p.records, problems: previewNotes(p.errors), blocked: blocking(p.errors).length > 0 };
      } catch (e) {
        items[i] = { zone, name, records: [], problems: [e instanceof ApiError ? e.cloudflareMessage : String(e)], blocked: true };
      }
      setPreviewing({ done: ++done, total: targets.length });
    });
    setPreviewing(null);
    setPreview(items);
  }

  function start(title: string, tasks: Parameters<typeof run.start>[0]) {
    setHeading(title);
    void run.start(tasks);
  }
  const notReady = (o: { status: string; problems: string[] }) => {
    if (o.status !== "ready" && o.status !== "unlocked") throw new Error(`DNS not ready: ${o.problems.join(" ") || o.status}`);
    return o;
  };

  if (run.state) {
    const touched = preview?.map((p) => p.zone) ?? confirm?.zones ?? [];
    return (
      <main>
        <h1>{heading}</h1>
        <RunView state={run.state} controls={run.controls} closeLabel="Back to Email Sending" onClose={() => {
          run.clear();
          setPreview(null);
          setConfirm(null);
          void readStatus(touched);
        }} />
      </main>
    );
  }

  if (preview) {
    const go = preview.filter((p) => !p.blocked && !p.already);
    return (
      <main>
        <h1>Preview Email Sending onboarding</h1>
        <p className="sub">Nothing has been sent yet: this was Cloudflare's dry run. {plural(go.length)} can be onboarded{preview.length > go.length ? ` · ${preview.length - go.length} skipped` : ""}.</p>
        <div className="tablewrap">
          <table aria-label="Onboarding preview">
            <thead><tr><th>Domain</th><th>Sends as</th><th>DNS records it uses</th><th>Notes</th><th>Result</th></tr></thead>
            <tbody>
              {preview.map((p) => (
                <tr key={p.zone.id}>
                  <td>{p.zone.name}</td>
                  <td className="m">{p.name}</td>
                  <td className="m wrap">{p.records.length ? p.records.map((r, i) => <div key={i} title={r.content}>{r.type} {r.name} {r.content.length > 60 ? `${r.content.slice(0, 57)}…` : r.content}</div>) : "—"}</td>
                  <td className="wrap">{p.problems.map((t, i) => <div key={i} className={p.blocked ? "warntext" : "note"}>{t}</div>)}</td>
                  <td><span className={`pill ${p.blocked ? "bad" : p.already ? "info" : "ok"}`}>{p.blocked ? "Skipped: fix this first" : p.already ? "Already on: skipped" : "Will be onboarded"}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="row actions">
          <button className="btn primary" disabled={go.length === 0} onClick={() => start("Onboarding for Email Sending", go.map((p) => ({
            id: p.zone.id, label: p.name, group: "Onboard",
            run: async () => notReady(await onboard(p.zone.id, p.name, credentials)),
          })))}>
            Onboard {plural(go.length)}
          </button>
          <button className="btn link" onClick={() => setPreview(null)}>Back</button>
        </div>
      </main>
    );
  }

  if (confirm) {
    const off = confirm.kind === "off";
    return (
      <main>
        <h1>{off ? "Turn off Email Sending" : "Add missing sending records"}</h1>
        <p className="sub">
          {off
            ? "This disables sending and removes Cloudflare's sending DNS records (cf-bounce MX, SPF and DKIM) on these domains, so mail sent from them through Cloudflare stops. Your other DNS records are not touched."
            : "Cloudflare adds the sending DNS records that are missing on these domains. Nothing else changes."}
        </p>
        <ul className="plainlist">{confirm.zones.map((z) => <li key={z.id}>{z.name} <span className="note m">{sendingOf(z).map((s) => s.name).join(", ")}</span></li>)}</ul>
        <div className="row actions">
          <button className={`btn ${off ? "danger" : "primary"}`} onClick={() => start(off ? "Turning off Email Sending" : "Adding missing sending records", confirm.zones.flatMap((z) => sendingOf(z).map((s) => ({
            id: `${z.id}:${sendingId(s)}`, label: s.name, group: off ? "Turn off" : "Add records",
            run: async () => (off ? turnOff(z.id, sendingId(s), credentials) : notReady(await ensureDns(z.id, sendingId(s), credentials))),
          }))))}>
            {off ? `Turn off sending for ${plural(confirm.zones.length)}` : `Add missing records for ${plural(confirm.zones.length)}`}
          </button>
          <button className="btn link" onClick={() => setConfirm(null)}>Back</button>
        </div>
      </main>
    );
  }

  return (
    <main>
      <div className="pagehead">
        <div className="grow">
          <h1>Email Sending</h1>
          <p className="sub">
            Onboard many domains to Cloudflare Email Sending at once, so mail can be sent from them through Cloudflare. This does not send any email and is
            separate from Email Routing (receiving). Needs the Email Sending: Edit permission.
          </p>
        </div>
      </div>

      <section className="panel" aria-label="Onboard domains">
        <div className="stephead"><span className="num">1</span>Choose the address domain</div>
        <div className="row gap">
          <label className="field">
            <span className="f">Send from</span>
            <select aria-label="Send from" value={from} onChange={(e) => setFrom(e.target.value as "apex" | "sub")}>
              <option value="apex">The domain itself (you@example.com)</option>
              <option value="sub">A subdomain of each domain</option>
            </select>
          </label>
          {from === "sub" && (
            <label className="field">
              <span className="f">Subdomain</span>
              <span className="row"><input aria-label="Subdomain" className="m" placeholder="mail" value={sub} onChange={(e) => setSub(e.target.value)} /><span className="note m">.example.com</span></span>
            </label>
          )}
        </div>
        <p className="note">
          A subdomain keeps sending separate from your normal mailbox (Microsoft 365, Google…); use it when a domain already receives mail elsewhere.
          Email Sending is in beta; on the Workers Free plan, mail only goes to verified addresses.
        </p>
        <div className="stephead gap"><span className="num">2</span>Select the domains below, then preview</div>
        <div className="row gap">
          <button className="btn primary" disabled={targets.length === 0 || !subOk || !!previewing} onClick={() => void makePreview()}>
            <Icon name="eye" /> Preview onboarding for {plural(targets.length)}
          </button>
          <button className="btn" disabled={fixTargets.length === 0} onClick={() => setConfirm({ kind: "fix", zones: fixTargets })}>
            <Icon name="refresh" /> Add missing records for {plural(fixTargets.length)}
          </button>
          <button className="btn danger" disabled={onTargets.length === 0} onClick={() => setConfirm({ kind: "off", zones: onTargets })}>
            Turn off for {plural(onTargets.length)}
          </button>
          {previewing && <span className="note" role="status"><Spinner /> Asking Cloudflare for a dry run… {previewing.done} of {previewing.total}</span>}
        </div>
      </section>

      {error ? (
        <div className="alert" role="alert"><strong>Could not load domains.</strong><div className="m">{error}</div></div>
      ) : domains === null ? (
        <p className="sub" role="status"><Spinner /> Loading domains…</p>
      ) : (
        <>
          {reading && (
            <div className="row">
              <span className="note" role="status">Reading Email Sending status… {reading.done} of {reading.total}</span>
              <progress max={reading.total} value={reading.done} aria-label="Reading status" />
            </div>
          )}
          <DataTable rows={rows} columns={COLUMNS} rowId={(r) => r.id} selected={selected} onSelected={setSelected} noun="domain"
            searchPlaceholder="Search domains" exportName="email-sending" feedback={feedback} selectFromListKey="name" onShownChange={setVisible} slashFocus
            actions={
              <button className="btn" disabled={!!reading} onClick={() => void readStatus((domains ?? []).filter((d) => (selected.size ? selected.has(d.id) : visible.some((v) => v.id === d.id))))}>
                <Icon name="refresh" /> {domains.length > AUTO_READ_MAX && info.size === 0 ? "Read status" : "Refresh status"}
              </button>
            } />
        </>
      )}
    </main>
  );
}
