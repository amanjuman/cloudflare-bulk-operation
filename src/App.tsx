import { useCallback, useEffect, useState } from "react";
import { ActivityLog } from "./components/ActivityLog";
import { ConnectPage, type Connected } from "./components/ConnectPage";
import { DomainsTab } from "./components/DomainsTab";
import { DnsTab } from "./components/dns/DnsTab";
import { RedirectsTab } from "./components/redirects/RedirectsTab";
import { SslTab } from "./components/SslTab";
import { EmailTab } from "./components/EmailTab";
import { PermissionsPage } from "./components/PermissionsPage";
import { TopBar, type Tab } from "./components/TopBar";
import { clearActivity } from "./lib/activity";
import { checkCredentials, type ConnectError } from "./lib/connect";
import { clearCredentials, loadCredentials, saveCredentials } from "./lib/credentials";
import { listSavedKeys, savedTagFor } from "./lib/savedKeys";

type State =
  | { phase: "starting" }
  | { phase: "connect"; error: ConnectError | null; remember: boolean }
  | { phase: "permissions"; session: Connected; autoContinue: boolean }
  | { phase: "app"; session: Connected };


const TIME_UP: ConnectError = {
  title: "Signed out: the time limit you chose is up.",
  detail: "This browser no longer holds the token. If it still exists, delete it on Cloudflare (My Profile → API Tokens, or the account's API Tokens page).",
  rejected: false,
};
/** setTimeout cannot wait longer than this (about 24.8 days). */
const MAX_WAIT = 2 ** 31 - 1;

const TABS: Tab[] = ["domains", "add", "dns", "clone", "txtcheck", "dmarc", "ssl", "redirects", "email"];
const PERMS_OK = "cfbm.permissionsOk";
const tabFromHash = (): Tab => {
  const t = window.location.hash.slice(1) as Tab;
  return TABS.includes(t) ? t : "domains";
};

export function App() {
  const [state, setState] = useState<State>(() =>
    loadCredentials() ? { phase: "starting" } : { phase: "connect", error: null, remember: false },
  );
  const [tab, setTab] = useState<Tab>(tabFromHash);
  // A tab stays mounted once opened, so its pending changes survive switching tabs.
  const [visited, setVisited] = useState<Set<Tab>>(() => new Set([tabFromHash()]));
  const openTab = (t: Tab) => {
    setTab(t);
    history.replaceState(null, "", `#${t}`);
    setVisited((v) => (v.has(t) ? v : new Set([...v, t])));
  };
  const [activityOpen, setActivityOpen] = useState(false);
  const closeActivity = useCallback(() => setActivityOpen(false), []);

  useEffect(() => {
    if (state.phase !== "starting") return;
    const stored = loadCredentials();
    if (!stored) return setState({ phase: "connect", error: null, remember: false });
    if (stored.signOutAt !== undefined && stored.signOutAt <= Date.now()) {
      clearCredentials();
      return setState({ phase: "connect", error: TIME_UP, remember: stored.remember });
    }
    let live = true;
    void checkCredentials(stored.credentials).then((r) => {
      if (!live) return;
      if (r.ok) {
        const tag = savedTagFor(stored.credentials);
        const session = { ...stored, accounts: r.accounts, ...(tag ? { tag } : {}) };
        // The permission check already passed in this browser tab: go straight back in.
        if (sessionStorage.getItem(PERMS_OK) === "1") return setState({ phase: "app", session });
        return setState({ phase: "permissions", session, autoContinue: true });
      }
      if (r.error.rejected) clearCredentials();
      setState({ phase: "connect", error: r.error, remember: stored.remember });
    });
    return () => {
      live = false;
    };
  }, [state.phase]);

  const signOutTime = state.phase === "app" || state.phase === "permissions" ? state.session.signOutAt : undefined;
  useEffect(() => {
    if (signOutTime === undefined) return;
    let timer: ReturnType<typeof setTimeout>;
    const check = () => {
      const left = signOutTime - Date.now();
      if (left <= 0) disconnect(TIME_UP);
      else timer = setTimeout(check, Math.min(left, MAX_WAIT));
    };
    check();
    return () => clearTimeout(timer);
  }, [signOutTime]);

  /** Forgets the session and everything shown for it. Keys saved under a company name stay. */
  function reset() {
    clearCredentials();
    sessionStorage.removeItem(PERMS_OK);
    history.replaceState(null, "", window.location.pathname);
    clearActivity();
    setActivityOpen(false);
    setVisited(new Set(["domains"]));
    setTab("domains");
  }

  function disconnect(error: ConnectError | null = null) {
    reset();
    setState({ phase: "connect", error, remember: false });
  }

  /** Switches to another saved company's key: a fresh start, as if connecting with it. */
  function switchTo(tag: string) {
    const k = listSavedKeys().find((s) => s.tag === tag);
    if (!k) return;
    reset();
    saveCredentials(k.credentials, false);
    setState({ phase: "starting" });
  }

  if (state.phase === "starting") {
    return (
      <main>
        <p className="sub" role="status">Connecting…</p>
      </main>
    );
  }

  if (state.phase === "connect") {
    return (
      <ConnectPage
        initialError={state.error}
        initialRemember={state.remember}
        onConnected={(session, fromSaved) => {
          sessionStorage.removeItem(PERMS_OK);
          setState({ phase: "permissions", session, autoContinue: !!fromSaved });
        }}
      />
    );
  }

  if (state.phase === "permissions") {
    const { session } = state;
    return (
      <PermissionsPage
        accounts={session.accounts}
        credentials={session.credentials}
        autoContinue={state.autoContinue}
        onContinue={() => {
          sessionStorage.setItem(PERMS_OK, "1");
          setState({ phase: "app", session });
        }}
        onDisconnect={() => disconnect()}
      />
    );
  }

  return (
    <div className="shell">
      <TopBar
        tab={tab}
        onTab={openTab}
        accounts={state.session.accounts}
        signOutAt={state.session.signOutAt}
        tag={state.session.tag}
        otherTags={listSavedKeys().map((k) => k.tag).filter((t) => t !== state.session.tag)}
        onSwitch={(t) => (t ? switchTo(t) : disconnect())}
        onActivity={() => setActivityOpen((o) => !o)}
        onDisconnect={() => disconnect()}
      />
      <div className="content">
      {TABS.filter((t) => visited.has(t)).map((t) => (
        <div role="tabpanel" key={t} hidden={tab !== t}>
          {t === "domains" ? (
            <DomainsTab accounts={state.session.accounts} credentials={state.session.credentials} />
          ) : t === "add" ? (
            <DomainsTab accounts={state.session.accounts} credentials={state.session.credentials} startAdding onAddClosed={() => { openTab("domains"); setVisited((v) => { const n = new Set(v); n.delete("add"); return n; }); }} />
          ) : t === "txtcheck" ? (
            <DnsTab accounts={state.session.accounts} credentials={state.session.credentials} mode="txtcheck" />
          ) : t === "clone" ? (
            <DnsTab accounts={state.session.accounts} credentials={state.session.credentials} mode="clone" />
          ) : t === "dns" ? (
            <DnsTab accounts={state.session.accounts} credentials={state.session.credentials} />
          ) : t === "dmarc" ? (
            <DnsTab accounts={state.session.accounts} credentials={state.session.credentials} mode="dmarc" />
          ) : t === "ssl" ? (
            <SslTab accounts={state.session.accounts} credentials={state.session.credentials} />
          ) : t === "email" ? (
            <EmailTab accounts={state.session.accounts} credentials={state.session.credentials} />
          ) : (
            <RedirectsTab accounts={state.session.accounts} credentials={state.session.credentials} />
          )}
        </div>
      ))}
      </div>
      {activityOpen && <ActivityLog onClose={closeActivity} />}
    </div>
  );
}
