import { Hono } from "hono";
import { errorResponse } from "./envelope";
import { accounts } from "./routes/accounts";
import { dnsLookup } from "./routes/dnsLookup";
import { tokens } from "./routes/tokens";
import { zones } from "./routes/zones";
import { httpsOnly, rateLimit, sameOrigin, securityHeaders } from "./security";

export interface Env {
  ASSETS: Fetcher;
  RATE_LIMITER: RateLimit;
}

export const app = new Hono<{ Bindings: Env }>();

app.use("*", securityHeaders(), httpsOnly());
app.use("/api/*", sameOrigin(), rateLimit());

app.route("/api", accounts);
app.route("/api", zones);
app.route("/api", tokens);
app.route("/api", dnsLookup);
app.all("/api/*", () => errorResponse(404, "not_found", "Not found"));

app.all("*", (c) => c.env.ASSETS.fetch(c.req.raw));

export default app;
