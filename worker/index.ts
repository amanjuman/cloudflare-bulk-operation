import { Hono } from "hono";
import { errorResponse } from "./envelope";

export interface Env {
  ASSETS: Fetcher;
  RATE_LIMITER: RateLimit;
}

export const app = new Hono<{ Bindings: Env }>();

app.all("/api/*", () => errorResponse(404, 404, "Not found"));

app.all("*", (c) => c.env.ASSETS.fetch(c.req.raw));

export default app;
