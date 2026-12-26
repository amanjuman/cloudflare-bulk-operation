import { useEffect, useState, type ReactNode } from "react";
import { timeLeft } from "../lib/lifetime";
import type { Account } from "../lib/api";
import { UsageMeter } from "./UsageMeter";

export type Tab = "domains" | "add" | "dns" | "clone" | "txtcheck" | "dmarc" | "ssl" | "redirects" | "email";

const icon = (d: ReactNode) => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{d}</svg>
);
const TABS: [Tab, string, ReactNode][] = [
  ["domains", "Domains", icon(<><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" /></>)],
  ["add", "Add domains", icon(<><circle cx="12" cy="12" r="9" /><path d="M12 8v8M8 12h8" /></>)],
  ["dns", "DNS", icon(<><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M3 10h18M9 4v16" /></>)],
  ["clone", "Copy DNS", icon(<><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V5a2 2 0 0 1 2-2h10" /></>)],
  ["txtcheck", "TXT & SPF check", icon(<><path d="M9 12l2 2 4-4" /><path d="M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6z" /></>)],
  ["dmarc", "DMARC", icon(<><rect x="3" y="5" width="18" height="14" rx="2" /><path d="m3 7 9 6 9-6" /></>)],
  ["ssl", "SSL/TLS", icon(<><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></>)],
  ["redirects", "Redirects", icon(<path d="M5 12h14M13 6l6 6-6 6" />)],
  ["email", "Email Sending", icon(<><path d="M22 2 11 13" /><path d="M22 2 15 22l-4-9-9-4 20-7z" /></>)],
];

type Props = {
  tab: Tab;
  onTab: (t: Tab) => void;
  accounts: Account[];
  /** When the app will sign out by itself, if a time limit was chosen. */
  signOutAt?: number;
  /** Company name of the saved key in use. */
  tag?: string;
  /** Other saved companies to switch to. */
  otherTags?: string[];
  /** Switches to a saved company; an empty name means "add another key" (back to the connect page). */
  onSwitch?: (tag: string) => void;
  onActivity: () => void;
  onDisconnect: () => void;
};

/** The app's side menu (a top bar on narrow screens). */
export function TopBar({ tab, onTab, accounts, signOutAt, tag, otherTags = [], onSwitch, onActivity, onDisconnect }: Props) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (signOutAt === undefined) return;
    const t = setInterval(() => tick((n) => n + 1), 15_000);
    return () => clearInterval(t);
  }, [signOutAt]);
  const label = accounts.length === 1 ? accounts[0]!.name : `${accounts.length} accounts`;
  return (
    <header className="sidebar">
      <span className="brand">
        <span className="logo">{icon(<path d="M4 7h16M4 12h16M4 17h10" />)}</span>
        CF Bulk Manager
      </span>
      <nav className="tabs" role="tablist" aria-orientation="vertical">
        {TABS.map(([id, name, svg]) => (
          <button key={id} role="tab" aria-selected={tab === id} className={tab === id ? "on" : ""} onClick={() => onTab(id)}>
            {svg}
            {name}
          </button>
        ))}
      </nav>
      <div className="right">
        {tag && <span className="acct company">{tag}</span>}
        <span className={tag ? "note" : "acct"} title={accounts.map((a) => a.name).join(", ")}>{label}</span>
        {onSwitch && (otherTags.length > 0 || tag) && (
          <select aria-label="Switch company" className="switch" value="" onChange={(e) => onSwitch(e.target.value === "+" ? "" : e.target.value)}>
            <option value="" disabled>Switch company…</option>
            {otherTags.map((t) => <option key={t} value={t}>{t}</option>)}
            <option value="+">Add another key…</option>
          </select>
        )}
        <UsageMeter />
        {signOutAt !== undefined && (
          <span className="signout" title={`Signs out at ${new Date(signOutAt).toLocaleString()}`}>
            {icon(<><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>)} Signs out in {timeLeft(signOutAt)}
          </span>
        )}
        <div className="links">
          <button className="btn link" onClick={onActivity}>Activity log</button>
          <button className="btn link" onClick={onDisconnect}>Disconnect</button>
        </div>
      </div>
    </header>
  );
}
