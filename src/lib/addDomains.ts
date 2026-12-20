import { DOMAIN } from "../../shared/domain";
import { ApiError, apiFetch } from "./api";
import type { Credentials } from "./credentials";

export type ParsedEntry = { name: string; warning?: string; exists?: true };
export type ParsedList = { entries: ParsedEntry[]; invalid: { line: number; text: string }[]; duplicates: number };

/** Common two-part endings (example.co.uk) that should not trigger the subdomain warning. */
const TWO_PART_SUFFIX = /\.(?:co|com|net|org|gov|edu|ac|or|ne|go)\.[a-z]{2}$/;

function tidy(raw: string): string {
  let s = raw.trim().toLowerCase();
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
  s = s.split(/[/?#]/, 1)[0]!;
  s = s.replace(/:\d+$/, "").replace(/\.$/, "").replace(/^www\./, "");
  if (/[^\x00-\x7f]/.test(s)) {
    try {
      s = new URL(`http://${s}`).hostname;
    } catch {
      /* left as typed; fails validation below */
    }
  }
  return s;
}

/**
 * Turns pasted text into domain names: one per line, commas and spaces also split; lower-cased,
 * http://, paths, ports and www. stripped, international names converted, duplicates removed.
 */
export function parseDomainList(text: string, existing: Set<string>): ParsedList {
  const entries: ParsedEntry[] = [];
  const invalid: ParsedList["invalid"] = [];
  const seen = new Set<string>();
  let duplicates = 0;
  text.split(/\r?\n/).forEach((lineText, i) => {
    for (const raw of lineText.split(/[\s,;]+/).filter(Boolean)) {
      const name = tidy(raw);
      if (!DOMAIN.test(name)) {
        invalid.push({ line: i + 1, text: raw });
        continue;
      }
      if (seen.has(name)) {
        duplicates++;
        continue;
      }
      seen.add(name);
      const e: ParsedEntry = { name };
      if (existing.has(name)) e.exists = true;
      else if (name.split(".").length > 2 && !(name.split(".").length === 3 && TWO_PART_SUFFIX.test(name))) {
        e.warning = "Looks like a subdomain; Cloudflare may refuse it.";
      }
      entries.push(e);
    }
  });
  return { entries, invalid, duplicates };
}

export type Sleep = (ms: number) => Promise<void>;
const realSleep: Sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Retries a call up to 3 times when Cloudflare or this site says "too many requests". */
async function withRetry<T>(fn: () => Promise<T>, sleep: Sleep): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof ApiError && err.status === 429 && attempt < 3) {
        await sleep(10_000);
        continue;
      }
      throw err;
    }
  }
}

export type AddResult =
  | { result: "added"; zoneId: string; nameservers: string[] }
  | { result: "exists"; error: string }
  | { result: "failed"; error: string };

export async function addDomain(accountId: string, name: string, credentials?: Credentials, sleep: Sleep = realSleep): Promise<AddResult> {
  try {
    const { result } = await withRetry(
      () => apiFetch<{ id: string; name_servers?: string[] }>("POST", "/api/zones", { body: { account: accountId, name }, credentials }),
      sleep,
    );
    return { result: "added", zoneId: result.id, nameservers: result.name_servers ?? [] };
  } catch (err) {
    const message = err instanceof ApiError ? err.cloudflareMessage : String(err);
    if (err instanceof ApiError && (err.code === 1061 || /already exists/i.test(message))) return { result: "exists", error: message };
    return { result: "failed", error: message };
  }
}

type ScannedRecord = Record<string, unknown> & { id?: string };

async function listScanned(zoneId: string, credentials: Credentials | undefined, sleep: Sleep): Promise<ScannedRecord[]> {
  const all: ScannedRecord[] = [];
  for (let page = 1; page <= 50; page++) {
    const { result, resultInfo } = await withRetry(
      () => apiFetch<ScannedRecord[]>("GET", `/api/zones/${zoneId}/dns_scan?page=${page}`, { credentials }),
      sleep,
    );
    all.push(...result);
    const perPage = resultInfo?.per_page ?? 100;
    if (result.length === 0 || (resultInfo?.total_count !== undefined ? page * perPage >= resultInfo.total_count : result.length < perPage)) break;
  }
  return all;
}

const SCAN_WAIT_MS = 4000;
const MAX_LOOKS = 5;

/**
 * Cloudflare's DNS scan runs in the background with no "finished" signal, so this looks at what
 * it found until two looks in a row agree (at most 5 looks, 4 s apart), then accepts everything.
 */
export async function importDns(zoneId: string, credentials?: Credentials, sleep: Sleep = realSleep): Promise<{ imported: number }> {
  await triggerDnsScan(zoneId, credentials, sleep);
  return acceptDnsScan(zoneId, credentials, sleep);
}

/** Starts Cloudflare's background DNS scan; start it early so it is done by the time it is collected. */
export async function triggerDnsScan(zoneId: string, credentials?: Credentials, sleep: Sleep = realSleep): Promise<void> {
  await withRetry(() => apiFetch("POST", `/api/zones/${zoneId}/dns_scan`, { credentials }), sleep);
}

/** Collects what a started scan found (see importDns) and accepts all of it. */
export async function acceptDnsScan(zoneId: string, credentials?: Credentials, sleep: Sleep = realSleep): Promise<{ imported: number }> {
  let previous = -1;
  let found: ScannedRecord[] = [];
  for (let look = 0; look < MAX_LOOKS; look++) {
    await sleep(SCAN_WAIT_MS);
    found = await listScanned(zoneId, credentials, sleep);
    if (found.length === previous) break;
    previous = found.length;
  }
  let imported = 0;
  for (let i = 0; i < found.length; i += 500) {
    const batch = found.slice(i, i + 500);
    await withRetry(() => apiFetch("POST", `/api/zones/${zoneId}/dns_scan/accept`, { body: { accepts: batch }, credentials }), sleep);
    imported += batch.length;
  }
  return { imported };
}

const pairKey = (ns: string[]) => ns.map((n) => n.toLowerCase().replace(/\.$/, "")).sort();

/** The nameserver pair most of an account's domains use (Cloudflare aims for one pair per account). */
export function usualPair(domains: { accountId: string; nameservers: string[] }[], accountId: string): { pair: string[]; count: number; of: number } | null {
  const mine = domains.filter((d) => d.accountId === accountId && d.nameservers.length);
  const counts = new Map<string, number>();
  for (const d of mine) {
    const k = pairKey(d.nameservers).join(" ");
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  const best = [...counts].sort((a, b) => b[1] - a[1])[0];
  return best ? { pair: best[0].split(" "), count: best[1], of: mine.length } : null;
}

/** Added domains grouped by the pair Cloudflare gave them; the usual pair (or the biggest group) first. */
export function nameserverGroups(rows: { name: string; nameservers: string[] }[], usual?: string[]): { pair: string[]; domains: string[]; usual: boolean }[] {
  const groups = new Map<string, string[]>();
  for (const r of rows) {
    if (!r.nameservers.length) continue;
    const k = pairKey(r.nameservers).join(" ");
    groups.set(k, [...(groups.get(k) ?? []), r.name]);
  }
  const list = [...groups].map(([k, domains]) => ({ pair: k.split(" "), domains }));
  const want = usual ? pairKey(usual).join(" ") : null;
  list.sort((a, b) => Number(b.pair.join(" ") === want) - Number(a.pair.join(" ") === want) || b.domains.length - a.domains.length);
  return list.map((g, i) => ({ ...g, usual: want ? g.pair.join(" ") === want : i === 0 }));
}
