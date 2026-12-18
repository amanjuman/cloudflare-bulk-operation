import { ApiError, listAllAccounts, type Account } from "./api";
import type { Credentials } from "./credentials";

export type ConnectError = { title: string; detail?: string; rejected: boolean };

export const NO_ACCOUNTS_MESSAGE =
  'Connected, but these credentials cannot see any Cloudflare account. Give the token the "Account Settings: Read" permission.';

/**
 * Turns a failed check into what the Connect page says. `rejected` means Cloudflare refused the
 * credentials themselves (Cloudflare's error codes are numbers; this site's own are strings).
 */
export function describeConnectError(err: unknown): ConnectError {
  if (!(err instanceof ApiError)) {
    return { title: "Could not check the credentials right now.", detail: String(err), rejected: false };
  }
  if (err.code === "invalid_characters") {
    return {
      title: "These credentials contain a character that cannot be sent.",
      detail: "This is usually an invisible character picked up when copying. Copy the token or key again and paste it.",
      rejected: true,
    };
  }
  if (err.status === 0 || err.status === 429 || err.status >= 500) {
    return { title: "Could not check the credentials right now.", detail: err.cloudflareMessage, rejected: false };
  }
  if (typeof err.code === "string") {
    return { title: "This site refused the request.", detail: err.cloudflareMessage, rejected: false };
  }
  return { title: "Cloudflare did not accept these credentials.", detail: err.cloudflareMessage, rejected: true };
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
