import { apiFetch, type Account } from "./api";
import type { Credentials } from "./credentials";

export type Domain = {
  id: string;
  name: string;
  status: string;
  plan: string;
  ns1: string;
  ns2: string;
  nameservers: string[];
  accountId: string;
  account: string;
  added: string;
  paused: boolean;
  devMode: "on" | "off";
  modified: string;
  /** Filled in by "Show SSL settings". */
  ssl?: string;
  alwaysHttps?: string;
  minTls?: string;
};

type Zone = {
  id: string;
  name: string;
  status: string;
  plan?: { name?: string };
  name_servers?: string[];
  account?: { id?: string; name?: string };
  created_on?: string;
  modified_on?: string;
  paused?: boolean;
  development_mode?: number;
};

function toDomain(z: Zone, fallback: Account): Domain {
  const ns = z.name_servers ?? [];
  return {
    id: z.id,
    name: z.name,
    status: z.status,
    plan: z.plan?.name ?? "",
    ns1: ns[0] ?? "",
    ns2: ns[1] ?? "",
    nameservers: ns,
    accountId: z.account?.id ?? fallback.id,
    account: z.account?.name ?? fallback.name,
    added: z.created_on?.slice(0, 10) ?? "",
    paused: z.paused ?? false,
    devMode: (z.development_mode ?? 0) > 0 ? "on" : "off",
    modified: z.modified_on?.slice(0, 10) ?? "",
  };
}

/** Every zone in every account, 50 per page. */
export async function listAllDomains(accounts: Account[], credentials?: Credentials): Promise<Domain[]> {
  const all: Domain[] = [];
  for (const account of accounts) {
    for (let page = 1; page <= 1000; page++) {
      const { result, resultInfo } = await apiFetch<Zone[]>("GET", `/api/zones?account=${account.id}&page=${page}`, { credentials });
      all.push(...result.map((z) => toDomain(z, account)));
      const perPage = resultInfo?.per_page ?? 50;
      const done = resultInfo?.total_count !== undefined ? page * perPage >= resultInfo.total_count : result.length < perPage;
      if (done || result.length === 0) break;
    }
  }
  return all;
}

export type StatusGroup = "active" | "pending" | "other";

export function statusGroup(status: string): StatusGroup {
  return status === "active" || status === "pending" ? status : "other";
}
