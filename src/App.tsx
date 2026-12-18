import { useCallback, useEffect, useState } from "react";
import { ActivityLog } from "./components/ActivityLog";
import { ConnectPage, type Connected } from "./components/ConnectPage";
import { DomainsTab } from "./components/DomainsTab";
import { DnsTab } from "./components/dns/DnsTab";
import { PermissionsPage } from "./components/PermissionsPage";
import { Placeholder } from "./components/Placeholder";
import { TopBar, type Tab } from "./components/TopBar";
import { clearActivity } from "./lib/activity";
import { checkCredentials, type ConnectError } from "./lib/connect";
import { clearCredentials, loadCredentials } from "./lib/credentials";

type State =
  | { phase: "starting" }
  | { phase: "connect"; error: ConnectError | null; remember: boolean }
  | { phase: "permissions"; session: Connected; autoContinue: boolean }
  | { phase: "app"; session: Connected };

const TITLES: Record<Tab, string> = { domains: "Domains", dns: "DNS records", redirects: "Redirects" };

export function App() {
  const [state, setState] = useState<State>(() =>
    loadCredentials() ? { phase: "starting" } : { phase: "connect", error: null, remember: false },
  );
  const [tab, setTab] = useState<Tab>("domains");
  // A tab stays mounted once opened, so its pending changes survive switching tabs.
  const [visited, setVisited] = useState<Set<Tab>>(() => new Set(["domains"]));
  const openTab = (t: Tab) => {
    setTab(t);
    setVisited((v) => (v.has(t) ? v : new Set([...v, t])));
  };
  const [activityOpen, setActivityOpen] = useState(false);
  const closeActivity = useCallback(() => setActivityOpen(false), []);

  useEffect(() => {
    if (state.phase !== "starting") return;
    const stored = loadCredentials();
    if (!stored) return setState({ phase: "connect", error: null, remember: false });
    let live = true;
    void checkCredentials(stored.credentials).then((r) => {
      if (!live) return;
      if (r.ok) return setState({ phase: "permissions", session: { ...stored, accounts: r.accounts }, autoContinue: true });
      if (r.error.rejected) clearCredentials();
      setState({ phase: "connect", error: r.error, remember: stored.remember });
    });
    return () => {
      live = false;
    };
  }, [state.phase]);

  function disconnect() {
    clearCredentials();
    clearActivity();
    setActivityOpen(false);
    setVisited(new Set(["domains"]));
    setTab("domains");
    setState({ phase: "connect", error: null, remember: false });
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
        onConnected={(session) => setState({ phase: "permissions", session, autoContinue: false })}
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
        onContinue={() => setState({ phase: "app", session })}
        onDisconnect={disconnect}
      />
    );
  }

  return (
    <>
      <TopBar
        tab={tab}
        onTab={openTab}
        accounts={state.session.accounts}
        onActivity={() => setActivityOpen((o) => !o)}
        onDisconnect={disconnect}
      />
      {(["domains", "dns", "redirects"] as Tab[]).filter((t) => visited.has(t)).map((t) => (
        <div role="tabpanel" key={t} hidden={tab !== t}>
          {t === "domains" ? (
            <DomainsTab accounts={state.session.accounts} credentials={state.session.credentials} />
          ) : t === "dns" ? (
            <DnsTab accounts={state.session.accounts} credentials={state.session.credentials} />
          ) : (
            <Placeholder title={TITLES[t]} />
          )}
        </div>
      ))}
      {activityOpen && <ActivityLog onClose={closeActivity} />}
    </>
  );
}
