import { useEffect, useMemo, useState } from "react";
import { Icon, Spinner } from "./icons";
import { ApiError, apiFetch, type Account } from "../lib/api";
import type { Credentials } from "../lib/credentials";
import { listAllDomains, type Domain } from "../lib/domains";
import { mapPool, withRetry } from "../lib/runner";
import { useFlash } from "../lib/useFlash";
import { useRunner } from "../lib/useRunner";
import { DataTable, type Column } from "./DataTable";
import { RunView } from "./RunView";

type Props = { accounts: Account[]; credentials: Credentials };

type SettingKey = "ssl" | "always_use_https" | "automatic_https_rewrites" | "min_tls_version";
const ON_OFF: [string, string][] = [["on", "On"], ["off", "Off"]];
const SETTINGS: { key: SettingKey; label: string; column: string; values: [string, string][] }[] = [
  { key: "ssl", label: "SSL/TLS encryption mode", column: "SSL/TLS mode", values: [["off", "Off"], ["flexible", "Flexible"], ["full", "Full"], ["strict", "Full (strict)"]] },
  { key: "always_use_https", label: "Always Use HTTPS", column: "Always HTTPS", values: ON_OFF },
  { key: "automatic_https_rewrites", label: "Automatic HTTPS Rewrites", column: "HTTPS rewrites", values: ON_OFF },
  { key: "min_tls_version", label: "Minimum TLS version", column: "Min TLS", values: [["1.0", "1.0"], ["1.1", "1.1"], ["1.2", "1.2"], ["1.3", "1.3"]] },
];
const shown = (key: SettingKey, raw: string | undefined) =>
  raw === undefined ? "…" : SETTINGS.find((s) => s.key === key)!.values.find(([v]) => v === raw)?.[1] ?? raw;

/** Reading every domain's settings costs 4 calls each, so very large lists are read on request. */
const AUTO_READ_MAX = 100;

type Row = { id: string; name: string; status: string; account: string } & Record<SettingKey, string>;
type Change = { zone: Domain; key: SettingKey; from: string | undefined; to: string };

const COLUMNS: Column<Row>[] = [
  { key: "name", label: "Domain", kind: "text" },
  { key: "status", label: "Status", kind: "choice", choices: ["active", "pending", "moved"] },
  ...SETTINGS.map((s): Column<Row> => ({ key: s.key, label: s.column, kind: "choice", choices: s.values.map(([, l]) => l) })),
  { key: "account", label: "Account", kind: "text" },
];

export function SslTab({ accounts, credentials }: Props) {
  const [domains, setDomains] = useState<Domain[] | null>(null);
  const [error, setError] = useState("");
  const [values, setValues] = useState<Map<string, Partial<Record<SettingKey, string>>>>(new Map());
  const [reading, setReading] = useState<{ done: number; total: number } | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [visible, setVisible] = useState<Row[]>([]);
  const [wanted, setWanted] = useState<Partial<Record<SettingKey, string>>>({});
  const [preview, setPreview] = useState<{ changes: Change[]; already: number } | null>(null);
  const feedback = useFlash();
  const run = useRunner();

  async function readSettings(list: Domain[]) {
    const read = async (zone: string, key: SettingKey) => {
      try {
        const { result } = await withRetry(() => apiFetch<{ value: string }>("GET", `/api/zones/${zone}/settings/${key}`, { credentials }));
        return String(result.value);
      } catch (e) {
        return e instanceof ApiError && e.status === 403 ? "no access" : "?";
      }
    };
    let done = 0;
    setReading({ done, total: list.length });
    await mapPool(list, 4, async (d) => {
      const got = await Promise.all(SETTINGS.map(async (s) => [s.key, await read(d.id, s.key)] as const));
      setValues((m) => new Map(m).set(d.id, Object.fromEntries(got)));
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
        if (list.length <= AUTO_READ_MAX) void readSettings(list);
      },
      (e) => live && setError(e instanceof ApiError ? e.cloudflareMessage : String(e)),
    );
    return () => {
      live = false;
    };
    // Reads once per connection.
  }, [accounts, credentials]);

  const rows: Row[] = useMemo(() => (domains ?? []).map((d) => {
    const v = values.get(d.id) ?? {};
    return { id: d.id, name: d.name, status: d.status, account: d.account,
      ssl: shown("ssl", v.ssl), always_use_https: shown("always_use_https", v.always_use_https),
      automatic_https_rewrites: shown("automatic_https_rewrites", v.automatic_https_rewrites), min_tls_version: shown("min_tls_version", v.min_tls_version) };
  }), [domains, values]);
  const targets = (domains ?? []).filter((d) => selected.has(d.id));
  const chosen = SETTINGS.filter((s) => wanted[s.key]);
  const plural = (n: number) => `${n} domain${n === 1 ? "" : "s"}`;

  function makePreview() {
    const changes: Change[] = [];
    let already = 0;
    for (const zone of targets) {
      for (const s of chosen) {
        const from = values.get(zone.id)?.[s.key];
        if (from === wanted[s.key]) already++;
        else changes.push({ zone, key: s.key, from, to: wanted[s.key]! });
      }
    }
    setPreview({ changes, already });
  }

  function apply(changes: Change[]) {
    void run.start(changes.map((c) => ({
      id: `${c.zone.id}:${c.key}`,
      label: c.zone.name,
      group: `${SETTINGS.find((s) => s.key === c.key)!.label}: ${shown(c.key, c.to)}`,
      run: () => apiFetch("PATCH", `/api/zones/${c.zone.id}/settings/${c.key}`, { body: { value: c.to }, credentials }),
    })));
  }

  if (preview) {
    const done = () => {
      const touched = [...new Map(preview.changes.map((c) => [c.zone.id, c.zone])).values()];
      run.clear();
      setPreview(null);
      void readSettings(touched);
    };
    return (
      <main>
        <h1>{run.state ? "Applying SSL/TLS changes" : "Preview SSL/TLS changes"}</h1>
        {run.state ? (
          <RunView state={run.state} controls={run.controls} closeLabel="Back to SSL/TLS" onClose={done} />
        ) : (
          <>
            <p className="sub">
              Nothing has been sent yet. {preview.changes.length} change{preview.changes.length === 1 ? "" : "s"} across{" "}
              {plural(new Set(preview.changes.map((c) => c.zone.id)).size)}
              {preview.already ? ` · ${preview.already} already set, skipped` : ""}.
            </p>
            {preview.changes.length > 0 && (
              <div className="tablewrap">
                <table aria-label="SSL/TLS changes">
                  <thead><tr><th>Domain</th><th>Setting</th><th>Change</th></tr></thead>
                  <tbody>
                    {preview.changes.map((c) => (
                      <tr key={`${c.zone.id}:${c.key}`}>
                        <td>{c.zone.name}</td>
                        <td>{SETTINGS.find((s) => s.key === c.key)!.label}</td>
                        <td>{c.from === undefined || c.from === "?" ? "unknown" : shown(c.key, c.from)} → {shown(c.key, c.to)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <div className="row actions">
              <button className="btn primary" disabled={preview.changes.length === 0} onClick={() => apply(preview.changes)}>
                Apply {preview.changes.length} change{preview.changes.length === 1 ? "" : "s"}
              </button>
              <button className="btn link" onClick={() => setPreview(null)}>Back</button>
            </div>
          </>
        )}
      </main>
    );
  }

  return (
    <main>
      <div className="pagehead">
        <div className="grow">
          <h1>SSL/TLS</h1>
          <p className="sub">See and change HTTPS settings on many domains at once. Needs the Zone Settings: Edit permission.</p>
        </div>
      </div>

      <section className="panel" aria-label="Change settings">
        <div className="stephead"><span className="num">1</span>Choose the new settings (leave the rest as they are)</div>
        <div className="row gap">
          {SETTINGS.map((s) => (
            <label key={s.key} className="field">
              <span className="f">{s.label}</span>
              <select aria-label={s.label} value={wanted[s.key] ?? ""} onChange={(e) => setWanted((w) => ({ ...w, [s.key]: e.target.value || undefined }))}>
                <option value="">Leave as is</option>
                {s.values.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </label>
          ))}
        </div>
        {wanted.ssl === "flexible" && (
          <p className="note warntext">Flexible only encrypts between visitors and Cloudflare; traffic to your server is plain HTTP. Use Full or Full (strict) when the server has a certificate.</p>
        )}
        {wanted.ssl === "strict" && (
          <p className="note">Full (strict) needs a valid certificate on your server (a Cloudflare Origin Certificate works); otherwise visitors get error 526.</p>
        )}
        <div className="stephead gap"><span className="num">2</span>Select the domains below, then preview</div>
        <div className="row gap">
          <button className="btn primary" disabled={targets.length === 0 || chosen.length === 0} onClick={makePreview}>
            <Icon name="eye" />
            Preview changes for {plural(targets.length)}
          </button>
          {chosen.length === 0 && <span className="note">Pick at least one setting.</span>}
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
              <span className="note" role="status">Reading current settings… {reading.done} of {reading.total}</span>
              <progress max={reading.total} value={reading.done} aria-label="Reading settings" />
            </div>
          )}
          <DataTable rows={rows} columns={COLUMNS} rowId={(r) => r.id} selected={selected} onSelected={setSelected} noun="domain"
            searchPlaceholder="Search domains" exportName="ssl-settings" feedback={feedback} selectFromListKey="name" onShownChange={setVisible} slashFocus
            actions={
              <button className="btn" disabled={!!reading} onClick={() => void readSettings((domains ?? []).filter((d) => (selected.size ? selected.has(d.id) : visible.some((v) => v.id === d.id))))}>
                {domains.length > AUTO_READ_MAX && values.size === 0 ? "Read current settings" : "Refresh settings"}
              </button>
            } />
        </>
      )}
    </main>
  );
}
