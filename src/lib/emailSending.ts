import { apiFetch, ApiError } from "./api";
import type { Credentials } from "./credentials";

/** Cloudflare Email Sending: onboarding domains so Workers / the REST API can send mail from them. */
export type SendingDomain = { id?: string; tag?: string; name: string; enabled: boolean };
export type DnsRecordLite = { type: string; name: string; content: string; priority?: number };
export type DnsError = { code: string; existing?: DnsRecordLite; missing?: DnsRecordLite; multiple?: DnsRecordLite[] | DnsRecordLite; conflicting_subdomain?: string };
export type DnsStatus = { status: "ready" | "unconfigured" | "unlocked" | "misconfigured"; errors: DnsError[]; records: DnsRecordLite[] };
export type Preview = { errors: DnsError[]; records: DnsRecordLite[] };

const TEXT: Record<string, string> = {
  "mx.missing": "The mail-return (cf-bounce) MX records are missing; onboarding adds them.",
  "mx.foreign": "An MX record there points to another mail provider. Remove it, or send from a subdomain instead.",
  "spf.missing": "The SPF record is missing; onboarding adds it.",
  "spf.foreign": "An SPF record there does not include Cloudflare. Edit it by hand.",
  "spf.multiple": "There is more than one SPF record. Keep one, then try again.",
  "dkim.missing": "The DKIM key is missing; onboarding adds it.",
  "dkim.conflict": "There is more than one DKIM record on Cloudflare's selector. Remove the extra one.",
  "dmarc.missing": "There is no DMARC record; onboarding adds one (p=reject).",
  "dmarc.multiple": "There is more than one DMARC record. Keep one, then try again.",
  "dmarc.incompatible": "The DMARC record does not work with Cloudflare sending. Edit it by hand.",
  "domainkey.delegated": "_domainkey is delegated to other nameservers. Remove that NS delegation first.",
  "sending_subdomain.conflict": "Another sending domain in this zone conflicts with this one.",
};
export const explain = (e: Pick<DnsError, "code">) => TEXT[e.code] ?? e.code;

/** Problems Cloudflare's DNS fix will not solve; they need manual cleanup first. */
const FIXABLE = new Set(["mx.missing", "spf.missing", "dkim.missing", "dmarc.missing"]);
export const blocking = (errors: DnsError[]) => errors.filter((e) => !FIXABLE.has(e.code));

export const sendingId = (s: SendingDomain) => s.id ?? s.tag ?? "";
const base = (zone: string) => `/api/zones/${zone}/email_sending`;

export async function listSending(zone: string, credentials?: Credentials): Promise<SendingDomain[]> {
  return (await apiFetch<SendingDomain[]>("GET", base(zone), { credentials })).result ?? [];
}
export async function previewSending(zone: string, name: string, credentials?: Credentials): Promise<Preview> {
  const { result } = await apiFetch<Preview>("POST", `${base(zone)}/preview`, { body: { name }, credentials });
  return { errors: result?.errors ?? [], records: result?.records ?? [] };
}
export async function dnsStatus(zone: string, id: string, credentials?: Credentials): Promise<DnsStatus> {
  const { result } = await apiFetch<DnsStatus>("GET", `${base(zone)}/${id}/dns_status`, { credentials });
  return { status: result.status, errors: result.errors ?? [], records: result.records ?? [] };
}
export async function fixDns(zone: string, id: string, credentials?: Credentials): Promise<DnsStatus> {
  const { result } = await apiFetch<DnsStatus>("POST", `${base(zone)}/${id}/dns`, { credentials });
  return { status: result.status, errors: result.errors ?? [], records: result.records ?? [] };
}
export async function turnOff(zone: string, id: string, credentials?: Credentials): Promise<void> {
  await apiFetch("DELETE", `${base(zone)}/${id}`, { credentials });
}

export type Outcome = { status: DnsStatus["status"]; problems: string[] };

/** Adds missing records unless something needs manual cleanup; returns the status afterwards. */
export async function ensureDns(zone: string, id: string, credentials?: Credentials): Promise<Outcome> {
  let s = await dnsStatus(zone, id, credentials);
  if (s.status !== "ready" && blocking(s.errors).length === 0) {
    try {
      s = await fixDns(zone, id, credentials);
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 409)) throw e;
      return { status: "misconfigured", problems: [e.cloudflareMessage] };
    }
  }
  return { status: s.status, problems: s.errors.map(explain) };
}

/** Onboards one domain (or subdomain) of a zone for Email Sending, then makes sure its DNS records are in place. */
export async function onboard(zone: string, name: string, credentials?: Credentials): Promise<Outcome> {
  let id: string;
  try {
    id = sendingId((await apiFetch<SendingDomain>("POST", base(zone), { body: { name }, credentials })).result);
  } catch (e) {
    // Already onboarded (for example from the dashboard): nothing to create, just check its records.
    if (!(e instanceof ApiError && /already exists/i.test(e.cloudflareMessage))) throw e;
    const found = (await listSending(zone, credentials)).find((s) => s.name === name);
    if (!found) throw e;
    id = sendingId(found);
  }
  return ensureDns(zone, id, credentials);
}
