import { useEffect, useState } from "react";
import type { Account } from "../lib/api";
import type { Credentials } from "../lib/credentials";
import { checkAccountPermissions, needsAttention, type AccountPermissions, type PermStatus } from "../lib/permissionCheck";
import { TOKEN_PAGE_URL } from "../permissions";

const LABEL: Record<PermStatus, [string, string]> = {
  ok: ["Found", "ok"],
  missing: ["Missing", "bad"],
  unchecked: ["Not checked", "info"],
  error: ["Could not check", "warnp"],
};

type Props = {
  accounts: Account[];
  credentials: Credentials;
  /** Skip this page when nothing needs attention (used when reconnecting on reload). */
  autoContinue: boolean;
  onContinue: () => void;
  onDisconnect: () => void;
};

export function PermissionsPage({ accounts, credentials, autoContinue, onContinue, onDisconnect }: Props) {
  const [run, setRun] = useState(0);
  const [results, setResults] = useState<AccountPermissions[] | null>(null);

  useEffect(() => {
    let live = true;
    setResults(null);
    void (async () => {
      const out: AccountPermissions[] = [];
      for (const a of accounts) out.push(await checkAccountPermissions(a, credentials));
      if (!live) return;
      if (autoContinue && run === 0 && !needsAttention(out)) return onContinue();
      setResults(out);
    })();
    return () => {
      live = false;
    };
    // Runs again only when "Check again" bumps `run`.
  }, [run]);

  if (!results) {
    return (
      <main>
        <p className="sub" role="status">Checking what this token can do…</p>
      </main>
    );
  }

  const attention = needsAttention(results);
  return (
    <main>
      <div className="connect wide">
        <h1>Token permissions</h1>
        <p className="sub">
          Checked with read-only requests; nothing was changed. Cloudflare cannot confirm Edit rights without making a
          change, so those are confirmed the first time you apply one, always after a preview.
        </p>
        {attention && (
          <div className="alert" role="alert">
            <strong>The token is missing permissions this app needs.</strong>
            <div>
              <a href={TOKEN_PAGE_URL} target="_blank" rel="noreferrer noopener">Edit the token on Cloudflare</a>, add
              them with Edit access, then check again.
            </div>
          </div>
        )}
        {results.map(({ account, results: rows }) => (
          <section className="panel" key={account.id}>
            {results.length > 1 && <h2>{account.name}</h2>}
            <table>
              <thead>
                <tr><th>Permission</th><th>Status</th><th>Detail</th></tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.permission}>
                    <td>{r.permission}</td>
                    <td><span className={`pill ${LABEL[r.status][1]}`}>{LABEL[r.status][0]}</span></td>
                    <td className="wrap">{r.detail ?? ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        ))}
        <div className="row actions">
          {attention ? (
            <>
              <button className="btn primary" onClick={() => setRun((n) => n + 1)}>Check again</button>
              <button className="btn" onClick={onContinue}>Continue anyway</button>
            </>
          ) : (
            <button className="btn primary" onClick={onContinue}>Continue</button>
          )}
          <button className="btn link" onClick={onDisconnect}>Disconnect</button>
        </div>
      </div>
    </main>
  );
}
