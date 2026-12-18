import { Hono } from "hono";
import { cfFetch } from "../cloudflare";
import { requireCredentials, type CredsVars } from "../credentials";
import { errorResponse } from "../envelope";
import type { Env } from "../index";

const ID = /^[0-9a-f]{32}$/;

/** Tells user tokens from account-owned tokens: each verify endpoint only accepts its own kind. */
export const tokens = new Hono<{ Bindings: Env } & CredsVars>();

tokens.get("/token/verify", requireCredentials(), (c) => cfFetch(c.get("creds"), "GET", "/user/tokens/verify"));

tokens.get(
  "/accounts/:account/token/verify",
  async (c, next) => {
    if (!ID.test(c.req.param("account"))) return errorResponse(400, "invalid_account", "Invalid account");
    await next();
  },
  requireCredentials(),
  (c) => cfFetch(c.get("creds"), "GET", `/accounts/${c.req.param("account")}/tokens/verify`),
);
