export type Credentials = { kind: "token"; token: string } | { kind: "key"; email: string; key: string };

const KEY = "cfbm.credentials";
/** When the app should forget the credentials (ms since epoch), kept in the same storage. */
const SIGN_OUT = "cfbm.signOutAt";

export function normalizeCredentials(c: Credentials): Credentials {
  return c.kind === "token" ? { kind: "token", token: c.token.trim() } : { kind: "key", email: c.email.trim(), key: c.key.trim() };
}

export function credentialsComplete(c: Credentials): boolean {
  const n = normalizeCredentials(c);
  return n.kind === "token" ? n.token !== "" : n.email !== "" && n.key !== "";
}

/** Tab storage by default; local storage only when the visitor ticks "Remember on this device". */
export function saveCredentials(c: Credentials, remember: boolean, signOutAt?: number): void {
  const json = JSON.stringify(normalizeCredentials(c));
  const [use, other] = remember ? [localStorage, sessionStorage] : [sessionStorage, localStorage];
  use.setItem(KEY, json);
  other.removeItem(KEY);
  other.removeItem(SIGN_OUT);
  if (signOutAt === undefined) use.removeItem(SIGN_OUT);
  else use.setItem(SIGN_OUT, String(signOutAt));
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

export function loadCredentials(): { credentials: Credentials; remember: boolean; signOutAt?: number } | null {
  for (const [storage, remember] of [[localStorage, true], [sessionStorage, false]] as const) {
    const raw = storage.getItem(KEY);
    if (raw === null) continue;
    const credentials = parse(raw);
    const at = Number(storage.getItem(SIGN_OUT));
    if (credentials) return at > 0 ? { credentials, remember, signOutAt: at } : { credentials, remember };
    storage.removeItem(KEY);
  }
  return null;
}

export function clearCredentials(): void {
  for (const s of [sessionStorage, localStorage]) {
    s.removeItem(KEY);
    s.removeItem(SIGN_OUT);
  }
}
