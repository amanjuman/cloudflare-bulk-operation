import { apiFetch, type Account } from "./api";
import type { Credentials } from "./credentials";
import { TOKEN_PAGE_URL } from "../permissions";

export type TokenKind =
  | { kind: "user" }
  | { kind: "account"; accountId: string; accountName: string }
  | { kind: "global-key" }
  | { kind: "unknown" };

async function accepted(path: string, credentials: Credentials): Promise<boolean> {
  try {
    await apiFetch("GET", path, { credentials });
    return true;
  } catch {
    return false;
  }
}

/**
 * User tokens pass /user/tokens/verify; account-owned tokens only pass their own account's
 * verify endpoint. Read-only; at most one call per account the token can see.
 */
export async function detectTokenKind(credentials: Credentials, accounts: Account[]): Promise<TokenKind> {
  if (credentials.kind === "key") return { kind: "global-key" };
  if (await accepted("/api/token/verify", credentials)) return { kind: "user" };
  for (const a of accounts) {
    if (await accepted(`/api/accounts/${a.id}/token/verify`, credentials)) {
      return { kind: "account", accountId: a.id, accountName: a.name };
    }
  }
  return { kind: "unknown" };
}

/** Where this kind of token is managed on Cloudflare. */
export function tokenEditUrl(k: TokenKind): string {
  return k.kind === "account" ? `https://dash.cloudflare.com/${k.accountId}/api-tokens` : TOKEN_PAGE_URL;
}
