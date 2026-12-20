import { ApiError, apiFetch, type Account } from "./api";
import type { Credentials } from "./credentials";

export type PermStatus = "ok" | "missing" | "unchecked" | "error";
export type PermResult = { permission: string; status: PermStatus; detail?: string; /** Only some pages need it; missing it is not a problem. */ optional?: true };
export type AccountPermissions = { account: Account; results: PermResult[] };

/** Cloudflare's "you may not do this" answers: Authentication error, Unauthorized to access requested resource. */
const DENIED_CODES = new Set<number | string>([10000, 9109]);

type Probe = { ok: true } | { ok: false; denied: boolean; message: string };

async function probe(path: string, credentials?: Credentials, notFoundIsOk = false): Promise<Probe> {
  try {
    await apiFetch("GET", path, { credentials });
    return { ok: true };
  } catch (err) {
    if (!(err instanceof ApiError)) return { ok: false, denied: false, message: String(err) };
    if (notFoundIsOk && err.status === 404) return { ok: true };
    return { ok: false, denied: err.status === 403 || DENIED_CODES.has(err.code), message: err.cloudflareMessage };
  }
}

function fromProbe(permission: string, p: Probe): PermResult {
  if (p.ok) return { permission, status: "ok" };
  return p.denied
    ? { permission, status: "missing", detail: p.message }
    : { permission, status: "error", detail: `Could not check: ${p.message}` };
}

/** What each permission is needed for, shown beside it on the permissions page. */
export const USED_FOR: Record<string, string> = {
  "Account Settings: Read": "Listing your accounts",
  "Zone: Edit": "Listing, adding and removing domains; pausing Cloudflare",
  "DNS: Edit": "DNS records, Quick TXT and DMARC",
  "Single Redirect: Edit": "Redirects (Redirect Rules)",
  "Email Sending: Edit": "Email Sending page: onboarding domains to Cloudflare Email Sending (optional)",
  "Zone Settings: Edit": "SSL/TLS mode, Always Use HTTPS, HTTPS rewrites, minimum TLS, development mode, Cloudflare DMARC Management",
};

const ZONE_LEVEL = ["DNS: Edit", "Single Redirect: Edit", "Zone Settings: Edit"];

/**
 * Checks what the credentials can do in one account using read-only calls only. Cloudflare offers
 * no way to confirm edit rights without making a change, so a pass here means read access was
 * confirmed; edit rights are proven by the first change, which is always previewed first.
 */
export async function checkAccountPermissions(account: Account, credentials?: Credentials): Promise<AccountPermissions> {
  const results: PermResult[] = [{ permission: "Account Settings: Read", status: "ok" }];
  const unchecked = (detail: string) => ZONE_LEVEL.map((permission) => ({ permission, status: "unchecked" as const, detail }));

  let zone: string | undefined;
  try {
    const { result } = await apiFetch<{ id: string }[]>("GET", `/api/zones?account=${account.id}&page=1`, { credentials });
    zone = result[0]?.id;
  } catch (err) {
    const p: Probe =
      err instanceof ApiError
        ? { ok: false, denied: err.status === 403 || DENIED_CODES.has(err.code), message: err.cloudflareMessage }
        : { ok: false, denied: false, message: String(err) };
    results.push(fromProbe("Zone: Edit", p), ...unchecked("Needs Zone access before it can be checked."));
    return { account, results };
  }

  if (!zone) {
    const detail =
      "No domains are visible in this account, so this cannot be checked yet. If the account does have domains, the token is missing Zone access.";
    results.push({ permission: "Zone: Edit", status: "unchecked", detail }, ...unchecked(detail));
    return { account, results };
  }

  results.push({ permission: "Zone: Edit", status: "ok" });
  results.push(fromProbe("DNS: Edit", await probe(`/api/zones/${zone}/dns_records?page=1`, credentials)));
  results.push(fromProbe("Single Redirect: Edit", await probe(`/api/zones/${zone}/redirects`, credentials, true)));
  results.push(fromProbe("Zone Settings: Edit", await probe(`/api/zones/${zone}/settings/ssl`, credentials)));
  const email = fromProbe("Email Sending: Edit", await probe(`/api/zones/${zone}/email_sending`, credentials));
  results.push({ ...email, optional: true, ...(email.status === "missing" ? { detail: "Not in this token. Only the Email Sending page needs it." } : {}) });
  return { account, results };
}

/** True when anything is missing or could not be checked because of an error. */
export function needsAttention(list: AccountPermissions[]): boolean {
  return list.some((a) => a.results.some((r) => !r.optional && (r.status === "missing" || r.status === "error")));
}
