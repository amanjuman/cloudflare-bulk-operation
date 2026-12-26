import { credentialsComplete, normalizeCredentials, type Credentials } from "./credentials";

/**
 * API tokens or keys the visitor chose to keep in this browser, each under a company name, so they
 * can switch between organisations. Stored as-is in this browser's local storage only: never sent
 * to the Worker or anywhere except Cloudflare's API, like any other credentials.
 */
export type SavedKey = { tag: string; credentials: Credentials };

const STORE = "cfbm.savedKeys";
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const sameCredentials = (a: Credentials, b: Credentials) => JSON.stringify(normalizeCredentials(a)) === JSON.stringify(normalizeCredentials(b));

export function listSavedKeys(): SavedKey[] {
  let raw: unknown;
  try {
    raw = JSON.parse(localStorage.getItem(STORE) ?? "[]");
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((v: unknown) => {
    const o = v as { tag?: unknown; credentials?: { kind?: unknown; token?: unknown; email?: unknown; key?: unknown } };
    const c = o?.credentials;
    if (typeof o?.tag !== "string" || !o.tag.trim() || !c) return [];
    const creds: Credentials | null =
      c.kind === "token" && typeof c.token === "string" ? { kind: "token", token: c.token }
      : c.kind === "key" && typeof c.email === "string" && typeof c.key === "string" ? { kind: "key", email: c.email, key: c.key }
      : null;
    return creds && credentialsComplete(creds) ? [{ tag: o.tag.trim(), credentials: normalizeCredentials(creds) }] : [];
  }).sort((a, b) => a.tag.localeCompare(b.tag, undefined, { sensitivity: "base" }));
}

function write(list: SavedKey[]) {
  if (list.length) localStorage.setItem(STORE, JSON.stringify(list));
  else localStorage.removeItem(STORE);
}

export function saveKey(tag: string, credentials: Credentials): void {
  write([...listSavedKeys().filter((k) => !same(k.tag, tag)), { tag: tag.trim(), credentials: normalizeCredentials(credentials) }]);
}

export function forgetSavedKey(tag: string): void {
  write(listSavedKeys().filter((k) => !same(k.tag, tag)));
}

export function savedTagFor(credentials: Credentials): string | undefined {
  return listSavedKeys().find((k) => sameCredentials(k.credentials, credentials))?.tag;
}
