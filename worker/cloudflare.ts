import { cloudflareAuthHeaders, type Credentials } from "./credentials";
import { errorResponse } from "./envelope";

export const CF_API = "https://api.cloudflare.com/client/v4";
const TIMEOUT_MS = 30_000;

/**
 * Makes one call to a fixed Cloudflare API path with the visitor's credentials and
 * returns Cloudflare's envelope (status and body unchanged). Nothing from the incoming
 * request is forwarded except the credentials.
 */
export async function cfFetch(
  creds: Credentials,
  method: string,
  path: string,
  opts: { query?: Record<string, string>; body?: unknown } = {},
): Promise<Response> {
  const url = new URL(CF_API + path);
  for (const [k, v] of Object.entries(opts.query ?? {})) url.searchParams.set(k, v);

  let upstream: Response;
  try {
    upstream = await fetch(url.toString(), {
      method,
      headers: { ...cloudflareAuthHeaders(creds), "Content-Type": "application/json" },
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === "TimeoutError") {
      return errorResponse(504, "upstream_timeout", "Cloudflare did not answer within 30 seconds.");
    }
    return errorResponse(502, "upstream_unreachable", "Could not reach Cloudflare. Try again in a moment.");
  }

  let body: unknown;
  try {
    body = await upstream.json();
  } catch {
    body = undefined;
  }
  if (typeof body !== "object" || body === null || typeof (body as { success?: unknown }).success !== "boolean") {
    return errorResponse(
      502,
      "upstream_invalid",
      `Cloudflare returned an unexpected response (HTTP ${upstream.status}). Try again in a moment.`,
    );
  }
  return Response.json(body, { status: upstream.status });
}
