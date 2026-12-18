import type { Env } from "../index";

export const ORIGIN = "https://app.test";

/** An Env with stubbed bindings, so tests control assets and rate limiting. */
export function makeEnv(overrides: Partial<Env> = {}): Env {
  return {
    ASSETS: { fetch: async () => new Response("<html></html>", { headers: { "content-type": "text/html" } }) } as unknown as Fetcher,
    RATE_LIMITER: { limit: async () => ({ success: true }) } as unknown as RateLimit,
    ...overrides,
  };
}

export function req(path: string, init: RequestInit = {}): Request {
  return new Request(ORIGIN + path, init);
}

/** Headers a same-origin fetch() from the app sends. */
export const SAME_ORIGIN = { "Sec-Fetch-Site": "same-origin" };
