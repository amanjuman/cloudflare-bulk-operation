import type { Account } from "../lib/api";
import { UsageMeter } from "./UsageMeter";

export type Tab = "domains" | "dns" | "redirects";
const TABS: [Tab, string][] = [["domains", "Domains"], ["dns", "DNS"], ["redirects", "Redirects"]];

type Props = {
  tab: Tab;
  onTab: (t: Tab) => void;
  accounts: Account[];
  onActivity: () => void;
  onDisconnect: () => void;
};

export function TopBar({ tab, onTab, accounts, onActivity, onDisconnect }: Props) {
  const label = accounts.length === 1 ? accounts[0]!.name : `${accounts.length} accounts`;
  return (
    <header className="topbar">
      <span className="brand">CF Bulk Manager</span>
      <nav className="tabs" role="tablist">
        {TABS.map(([id, name]) => (
          <button key={id} role="tab" aria-selected={tab === id} className={tab === id ? "on" : ""} onClick={() => onTab(id)}>
            {name}
          </button>
        ))}
      </nav>
      <div className="right">
        <span title={accounts.map((a) => a.name).join(", ")}>{label}</span>
        <UsageMeter />
        <button className="btn link" onClick={onActivity}>Activity log</button>
        <button className="btn link" onClick={onDisconnect}>Disconnect</button>
      </div>
    </header>
  );
}
