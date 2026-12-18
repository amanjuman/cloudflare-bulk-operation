import { ApiError, listAllAccounts, type Account } from "./api";
import type { Credentials } from "./credentials";

export type ConnectError = { title: string; detail?: string; rejected: boolean };

export const NO_ACCOUNTS_MESSAGE =
  'Connected, but these credentials cannot see any Cloudflare account. Give the token the "Account Settings: Read" permission.';

/** Turns a failed check into what the Connect page says. `rejected` means the credentials themselves are bad. */
export function describeConnectError(err: unknown): ConnectError {
  if (err instanceof ApiError) {
    const temporary = err.status === 0 || err.status === 429 || err.status >= 500;
    return temporary
      ? { title: "Could not check the credentials right now.", detail: err.cloudflareMessage, rejected: false }
      : { title: "Cloudflare did not accept these credentials.", detail: err.cloudflareMessage, rejected: true };
  }
  return { title: "Could not check the credentials right now.", detail: String(err), rejected: false };
}

export type ConnectResult = { ok: true; accounts: Account[] } | { ok: false; error: ConnectError };

export async function checkCredentials(credentials: Credentials): Promise<ConnectResult> {
  try {
    const accounts = await listAllAccounts(credentials);
    if (accounts.length === 0) return { ok: false, error: { title: NO_ACCOUNTS_MESSAGE, rejected: false } };
    return { ok: true, accounts };
  } catch (err) {
    return { ok: false, error: describeConnectError(err) };
  }
}
