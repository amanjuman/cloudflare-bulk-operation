import { logActivity } from "./activity";
import { loadCredentials, type Credentials } from "./credentials";
import { recordCall } from "./usage";

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: number | string,
    public cloudflareMessage: string,
  ) {
    super(cloudflareMessage);
    this.name = "ApiError";
  }
}

export type ResultInfo = { page: number; per_page: number; count: number; total_count: number };

type CfError = { code: number | string; message: string; error_chain?: CfError[] };

/** "Invalid request headers: Invalid format for Authorization header" — the chain holds the useful part. */
function errorText(e: CfError): string {
  const chain = e.error_chain?.map(errorText).filter(Boolean) ?? [];
  return chain.length ? `${e.message}: ${chain.join("; ")}` : e.message;
}

type Envelope<T> = {
  success: boolean;
  errors?: CfError[];
  result: T;
  result_info?: ResultInfo;
};

function authHeaders(c: Credentials): Record<string, string> {
  return c.kind === "token" ? { Authorization: `Bearer ${c.token}` } : { "X-Auth-Email": c.email, "X-Auth-Key": c.key };
}

/**
 * The single way the page talks to the Worker. Every call is counted for the usage
 * meter and written to the Activity log (method, path, status, error; never credentials).
 */
export async function apiFetch<T>(
  method: string,
  path: string,
  opts: { body?: unknown; credentials?: Credentials } = {},
): Promise<{ result: T; resultInfo?: ResultInfo }> {
  const creds = opts.credentials ?? loadCredentials()?.credentials;
  if (!creds) throw new ApiError(401, 401, "Not connected");
  const started = performance.now();
  const log = (status: number | null, ok: boolean, error?: string) =>
    logActivity({ time: new Date().toISOString(), method, path, status, ok, error, ms: Math.round(performance.now() - started) });

  const auth = authHeaders(creds);
  if (!Object.values(auth).every((v) => /^[\x20-\x7E]*$/.test(v))) {
    // A browser cannot put these in a header (often an invisible character picked up when copying).
    throw new ApiError(0, "invalid_characters", "The credentials contain a character that cannot be sent.");
  }

  recordCall();
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      headers: { ...auth, ...(opts.body === undefined ? {} : { "Content-Type": "application/json" }) },
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });
  } catch {
    const msg = "Could not reach this site's server. Check your connection.";
    log(null, false, msg);
    throw new ApiError(0, "network", msg);
  }

  let body: Envelope<T> | undefined;
  try {
    body = (await res.json()) as Envelope<T>;
  } catch {
    body = undefined;
  }
  if (!body || typeof body.success !== "boolean") {
    const msg = `Unexpected response (HTTP ${res.status}).`;
    log(res.status, false, msg);
    throw new ApiError(res.status, "invalid_response", msg);
  }
  if (!body.success) {
    const first = body.errors?.[0];
    const msg = body.errors?.map(errorText).join("; ") || `Request failed (HTTP ${res.status}).`;
    log(res.status, false, msg);
    throw new ApiError(res.status, first?.code ?? res.status, msg);
  }
  log(res.status, true);
  return { result: body.result, resultInfo: body.result_info };
}

export type Account = { id: string; name: string; type: string };

export async function listAllAccounts(credentials?: Credentials): Promise<Account[]> {
  const all: Account[] = [];
  for (let page = 1; page <= 1000; page++) {
    const { result, resultInfo } = await apiFetch<Account[]>("GET", `/api/accounts?page=${page}`, { credentials });
    all.push(...result.map(({ id, name, type }) => ({ id, name, type })));
    const perPage = resultInfo?.per_page ?? 50;
    const done = resultInfo?.total_count !== undefined ? page * perPage >= resultInfo.total_count : result.length < perPage;
    if (done || result.length === 0) break;
  }
  return all;
}
