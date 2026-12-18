export type Credentials = { kind: "token"; token: string } | { kind: "key"; email: string; key: string };

const KEY = "cfbm.credentials";

export function normalizeCredentials(c: Credentials): Credentials {
  return c.kind === "token" ? { kind: "token", token: c.token.trim() } : { kind: "key", email: c.email.trim(), key: c.key.trim() };
}

export function credentialsComplete(c: Credentials): boolean {
  const n = normalizeCredentials(c);
  return n.kind === "token" ? n.token !== "" : n.email !== "" && n.key !== "";
}

/** Tab storage by default; local storage only when the visitor ticks "Remember on this device". */
export function saveCredentials(c: Credentials, remember: boolean): void {
  const json = JSON.stringify(normalizeCredentials(c));
  (remember ? localStorage : sessionStorage).setItem(KEY, json);
  (remember ? sessionStorage : localStorage).removeItem(KEY);
}

function parse(raw: string | null): Credentials | null {
  if (raw === null) return null;
  try {
    const v = JSON.parse(raw) as Partial<Record<string, unknown>>;
    if (v.kind === "token" && typeof v.token === "string") {
      const c: Credentials = { kind: "token", token: v.token };
      return credentialsComplete(c) ? normalizeCredentials(c) : null;
    }
    if (v.kind === "key" && typeof v.email === "string" && typeof v.key === "string") {
      const c: Credentials = { kind: "key", email: v.email, key: v.key };
      return credentialsComplete(c) ? normalizeCredentials(c) : null;
    }
  } catch {
    /* malformed */
  }
  return null;
}

export function loadCredentials(): { credentials: Credentials; remember: boolean } | null {
  for (const [storage, remember] of [[localStorage, true], [sessionStorage, false]] as const) {
    const raw = storage.getItem(KEY);
    if (raw === null) continue;
    const credentials = parse(raw);
    if (credentials) return { credentials, remember };
    storage.removeItem(KEY);
  }
  return null;
}

export function clearCredentials(): void {
  sessionStorage.removeItem(KEY);
  localStorage.removeItem(KEY);
}
