import { useState, type FormEvent } from "react";
import type { Account } from "../lib/api";
import { checkCredentials, type ConnectError } from "../lib/connect";
import { credentialsComplete, normalizeCredentials, saveCredentials, type Credentials } from "../lib/credentials";
import { forgetSavedKey, listSavedKeys, saveKey, savedTagFor, type SavedKey } from "../lib/savedKeys";
import { accountTokenUrl, ALL_SCOPES, DEPLOY_OWN_COPY_URL, permissionsFor, SCOPES, userTokenUrl, type Scope } from "../permissions";
import { cloudflareEndDate, LIFETIMES, signOutAt, type Lifetime } from "../lib/lifetime";
import { Hero } from "./Hero";
import { Icon, Spinner, type IconName } from "./icons";

const FEATURES: [IconName, string, string][] = [
  ["globe", "Domains", "Add many at once, check they share the same nameservers, pause or remove"],
  ["table", "DNS", "Edit records across domains, copy one domain's DNS to another, fix TXT and SPF records"],
  ["mail", "DMARC", "DMARC records and Cloudflare DMARC reports"],
  ["lock", "SSL/TLS", "Encryption mode, Always HTTPS, minimum TLS"],
  ["arrow", "Redirects", "Redirect Rules for many domains: whole domain, www, custom"],
  ["send", "Email Sending", "Onboard domains to Cloudflare Email Sending"],
];
const STEPS: [IconName, string, string][] = [
  ["key", "Connect", "with a Cloudflare token limited to what you need"],
  ["eye", "Preview", "every change before anything is sent"],
  ["check", "Apply", "with progress, pause, and retry of failures"],
];

export type Connected = { credentials: Credentials; remember: boolean; accounts: Account[]; /** When the app forgets the credentials. */ signOutAt?: number; /** Company name of a key saved in this browser. */ tag?: string };

type Props = {
  onConnected: (c: Connected, fromSaved?: boolean) => void;
  initialError?: ConnectError | null;
  initialRemember?: boolean;
};

export function ConnectPage({ onConnected, initialError = null, initialRemember = false }: Props) {
  const [mode, setMode] = useState<"token" | "key">("token");
  const [token, setToken] = useState("");
  const [email, setEmail] = useState("");
  const [key, setKey] = useState("");
  const [remember, setRemember] = useState(initialRemember);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<ConnectError | null>(initialError);
  const [scopes, setScopes] = useState<Scope[]>(ALL_SCOPES);
  const [lifetime, setLifetime] = useState<Lifetime>("1h");
  const endDate = cloudflareEndDate(lifetime);
  const lifetimeLabel = LIFETIMES.find((l) => l.id === lifetime)!.label;
  const lifetimeOptions = LIFETIMES.map((l) => <option key={l.id} value={l.id}>{l.label}</option>);
  const [saved, setSaved] = useState<SavedKey[]>(listSavedKeys);
  const [save, setSave] = useState(false);
  const [tag, setTag] = useState("");
  const [busyTag, setBusyTag] = useState("");
  const toggleScope = (id: Scope) => setScopes((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));

  const credentials: Credentials = mode === "token" ? { kind: "token", token } : { kind: "key", email, key };
  const canSubmit = credentialsComplete(credentials) && !checking && !busyTag && (!save || tag.trim() !== "");

  /** Connects with a key saved in this browser. Saved keys have no sign-out time: they stay until forgotten. */
  async function useSaved(k: SavedKey) {
    setBusyTag(k.tag);
    setError(null);
    const result = await checkCredentials(k.credentials);
    setBusyTag("");
    if (!result.ok) return setError(result.error);
    saveCredentials(k.credentials, false);
    onConnected({ credentials: k.credentials, remember: false, accounts: result.accounts, tag: k.tag }, true);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!canSubmit) return;
    setChecking(true);
    setError(null);
    const creds = normalizeCredentials(credentials);
    const result = await checkCredentials(creds);
    setChecking(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    const at = signOutAt(lifetime);
    saveCredentials(creds, remember, at);
    if (save) saveKey(tag, creds);
    const savedTag = savedTagFor(creds);
    onConnected({ credentials: creds, remember, accounts: result.accounts, ...(at ? { signOutAt: at } : {}), ...(savedTag ? { tag: savedTag } : {}) });
  }

  return (
    <main className="landing">
      <section className="intro">
        <h1><span className="logo" aria-hidden="true"><Icon name="logo" size={18} /></span>CF Bulk Manager</h1>
        <p className="lead">Change hundreds of Cloudflare domains as easily as one.</p>
        <Hero />
        <ol className="steps" aria-label="How it works">
          {STEPS.map(([icon, title, text], i) => (
            <li key={title}><span className="num">{i + 1}</span><Icon name={icon} /> <strong>{title}</strong> <span>{text}</span></li>
          ))}
        </ol>
        <ul className="features" aria-label="What it does">
          {FEATURES.map(([icon, title, text]) => (
            <li key={title}><span className="ficon"><Icon name={icon} size={18} /></span><div><strong>{title}</strong><span>{text}</span></div></li>
          ))}
        </ul>
      </section>
      <div className="connect">
        {saved.length > 0 && (
          <section className="panel savedkeys" aria-label="Saved keys">
            <h2 className="cardtitle"><Icon name="building" size={18} /> Saved keys</h2>
            <ul>
              {saved.map((k) => (
                <li key={k.tag} className="row">
                  <button type="button" className="btn grow" aria-label={`Connect to ${k.tag}`} disabled={!!busyTag || checking} onClick={() => void useSaved(k)}>
                    {busyTag === k.tag ? <Spinner /> : <Icon name="key" />} <strong>{k.tag}</strong>
                    <span className="note">{k.credentials.kind === "token" ? "API token" : `Global API key · ${k.credentials.email}`}</span>
                  </button>
                  <button type="button" className="btn link" aria-label={`Forget ${k.tag}`} title="Remove this key from this browser"
                    onClick={() => { forgetSavedKey(k.tag); setSaved(listSavedKeys()); }}>Forget</button>
                </li>
              ))}
            </ul>
            <p className="note">Saved in this browser only, without a password: anyone using this browser profile can use them.</p>
          </section>
        )}
        <form className="panel" onSubmit={submit}>
          <h2 className="cardtitle"><Icon name="key" size={18} /> Connect your Cloudflare account</h2>
          <div className="seg" role="radiogroup" aria-label="How to connect">
            <button type="button" role="radio" aria-checked={mode === "token"} className={mode === "token" ? "on" : ""} onClick={() => setMode("token")}>
              API token (recommended)
            </button>
            <button type="button" role="radio" aria-checked={mode === "key"} className={mode === "key" ? "on" : ""} onClick={() => setMode("key")}>
              E-mail + Global API key
            </button>
          </div>

          {mode === "token" ? (
            <>
              <label className="f" htmlFor="cf-token">Cloudflare API token</label>
              <input id="cf-token" className="full m" type="password" autoComplete="off" spellCheck={false} value={token} onChange={(e) => setToken(e.target.value)} />
              <details className="maketoken" open={!token}>
                <summary>No token yet? Create one with just the permissions you need</summary>
                <fieldset className="scopes">
                  <legend>What will you use this token for?</legend>
                  <label className="scope locked">
                    <input type="checkbox" checked disabled /> <Icon name="globe" />
                    <span><strong>Domains</strong><small>Always included: list, add and remove domains</small></span>
                  </label>
                  {SCOPES.map((sc) => (
                    <label key={sc.id} className="scope">
                      <input type="checkbox" checked={scopes.includes(sc.id)} onChange={() => toggleScope(sc.id)} />{" "}
                      <Icon name={sc.id === "dns" ? "table" : sc.id === "redirects" ? "arrow" : sc.id === "email" ? "send" : "lock"} />
                      <span><strong>{sc.title}</strong><small>{sc.detail}</small></span>
                    </label>
                  ))}
                </fieldset>
                <p className="note">Needs: {permissionsFor(scopes).join(", ")}.</p>
                {scopes.includes("email") && (
                  <p className="note">
                    For a user token, check that <em>Account → Email Sending → Edit</em> is on Cloudflare's form and add it if not; the account token link
                    fills it in.
                  </p>
                )}
                <div className="lifetime">
                  <label className="f" htmlFor="cf-lifetime"><Icon name="clock" /> Token lifetime</label>
                  <select id="cf-lifetime" value={lifetime} onChange={(e) => setLifetime(e.target.value as Lifetime)}>{lifetimeOptions}</select>
                  {endDate && (
                    <p className="note">
                      On Cloudflare's form, set the expiry (<em>TTL</em>, or <em>Token expiration → Custom</em>) to end on{" "}
                      <strong>{endDate.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric" })}</strong>.
                      Cloudflare counts expiry in whole days, so this app also signs out after {lifetimeLabel}.
                    </p>
                  )}
                </div>
                <div className="row">
                  <a className="btn" href={userTokenUrl(scopes)} target="_blank" rel="noreferrer noopener"><Icon name="user" /> Create a user token</a>
                  <a className="btn" href={accountTokenUrl(scopes)} target="_blank" rel="noreferrer noopener"><Icon name="building" /> Create an account token</a>
                </div>
              <p className="note">
                A user token can cover all your Cloudflare accounts, so one token manages them all. An account token only
                works for the one account it is created in.
              </p>
              </details>
            </>
          ) : (
            <>
              <label className="f" htmlFor="cf-email">Cloudflare account e-mail</label>
              <input id="cf-email" className="full" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} />
              <label className="f gap" htmlFor="cf-key">Global API key</label>
              <input id="cf-key" className="full m" type="password" autoComplete="off" spellCheck={false} value={key} onChange={(e) => setKey(e.target.value)} />
              <p className="note">The Global API key can do anything on your account. A scoped API token is safer.</p>
            </>
          )}

          <div className="row check">
            <label className="row"><input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /> Remember on this device</label>
            <span className="grow" />
            <label htmlFor="cf-signout" className="note"><Icon name="clock" /> Sign out after</label>
            <select id="cf-signout" value={lifetime} onChange={(e) => setLifetime(e.target.value as Lifetime)}>{lifetimeOptions}</select>
          </div>

          <div className="savekey">
            <label className="row"><input type="checkbox" checked={save} onChange={(e) => setSave(e.target.checked)} /> Save this key in this browser</label>
            {save && (
              <>
                <label className="f" htmlFor="cf-tag">Company name</label>
                <input id="cf-tag" className="full" value={tag} maxLength={60} placeholder="e.g. Acme Ltd" onChange={(e) => setTag(e.target.value)} />
                <p className="note">
                  Lets you switch between companies without finding the key again. It is kept as-is in this browser (no password), stays until you
                  press Forget, and is only ever sent to Cloudflare. Use it only on your own computer.
                </p>
              </>
            )}
          </div>

          {error && (
            <div className="alert" role="alert">
              <strong>{error.title}</strong>
              {error.detail && <div className="m">{error.detail}</div>}
            </div>
          )}

          <button className="btn primary full" type="submit" disabled={!canSubmit} aria-busy={checking}>
            {checking ? <><Spinner /> Checking…</> : "Connect"}
          </button>
        </form>
        <p className="note privacy">
          <Icon name="shield" /> Your credentials stay in this browser and are passed straight to Cloudflare with each request. This site stores
          nothing and has no accounts; keys you choose to save are kept in this browser only. The code is open source; you can{" "}
          {DEPLOY_OWN_COPY_URL ? <a href={DEPLOY_OWN_COPY_URL} rel="noreferrer">deploy your own copy</a> : "deploy your own copy"}.
        </p>
      </div>
    </main>
  );
}
