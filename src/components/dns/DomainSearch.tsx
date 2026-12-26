import { useMemo, useState } from "react";
import type { Zone } from "../../lib/dns";

const LIMIT = 50;

/** Matches first by exact name, then names starting with the text, then containing it; shorter names first. */
export function matchDomains(zones: Zone[], text: string): Zone[] {
  const q = text.trim().toLowerCase();
  if (!q) return [];
  const rank = (n: string) => (n === q ? 0 : n.startsWith(q) ? 1 : 2);
  return zones
    .filter((z) => z.name.toLowerCase().includes(q))
    .sort((a, b) => {
      const x = a.name.toLowerCase(), y = b.name.toLowerCase();
      return rank(x) - rank(y) || x.length - y.length || x.localeCompare(y);
    });
}

/**
 * A search box for one domain. The list shows only names that match what is typed (at most 50),
 * so a few thousand domains never fill the screen. Arrow keys and Enter pick; Escape closes.
 */
export function DomainSearch({ id, label, zones, value, onChange }: { id: string; label: string; zones: Zone[]; value: string; onChange: (v: string) => void }) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const matches = useMemo(() => matchDomains(zones, value), [zones, value]);
  const shown = matches.slice(0, LIMIT);
  const exact = shown.length === 1 && shown[0]!.name.toLowerCase() === value.trim().toLowerCase();
  const visible = open && shown.length > 0 && !exact;
  const listId = `${id}-list`;

  const pick = (z: Zone) => { onChange(z.name); setOpen(false); setActive(-1); };

  return (
    <div className="domainsearch">
      <input id={id} role="combobox" aria-label={label} aria-expanded={visible} aria-controls={listId} aria-autocomplete="list"
        aria-activedescendant={visible && active >= 0 ? `${listId}-${active}` : undefined}
        className="m" value={value} placeholder="Type to search your domains" autoComplete="off" spellCheck={false}
        onChange={(e) => { onChange(e.target.value); setOpen(true); setActive(-1); }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={(e) => {
          if (e.key === "Escape" && visible) { e.preventDefault(); e.stopPropagation(); setOpen(false); }
          else if (e.key === "ArrowDown") { e.preventDefault(); setOpen(true); setActive((a) => Math.min(a + 1, shown.length - 1)); }
          else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
          else if (e.key === "Enter" && visible) { e.preventDefault(); const z = shown[active >= 0 ? active : 0]; if (z) pick(z); }
        }} />
      {visible && (
        <div className="domainsearch-pop">
          <ul id={listId} role="listbox" aria-label={`${label} matches`}>
            {shown.map((z, i) => (
              <li key={z.id} id={`${listId}-${i}`} role="option" aria-selected={i === active} className={i === active ? "on" : ""}
                onMouseDown={(e) => e.preventDefault()} onClick={() => pick(z)} onMouseEnter={() => setActive(i)}>
                {z.name}
              </li>
            ))}
          </ul>
          {matches.length > LIMIT && <p className="note">and {matches.length - LIMIT} more: keep typing to narrow it down</p>}
        </div>
      )}
    </div>
  );
}
