/** Token permissions the app needs, as named on Cloudflare's token page. */
export const TOKEN_PERMISSIONS = [
  "Account Settings: Read",
  "Zone: Edit",
  "DNS: Edit",
  "Single Redirect: Edit",
  "Zone Settings: Edit",
];

export const TOKEN_PAGE_URL = "https://dash.cloudflare.com/profile/api-tokens";
/** Set to the public repo's README "#deploy-your-own-copy" anchor once the GitHub repo exists. */
export const DEPLOY_OWN_COPY_URL = "https://github.com/amanjuman/cloudflare-bulk-operation#deploy-your-own-copy";

const TOKEN_NAME = "CF Bulk Manager";

type Key = { key: string; type: string };

/** Always in a token: listing accounts and domains (and adding/removing domains). */
const BASE = {
  permissions: ["Account Settings: Read", "Zone: Edit"],
  // User templates take short keys and silently drop unknown ones. Account templates take exact
  // permission group IDs, read from Cloudflare's permission group list on 2026-12-18.
  userKeys: [{ key: "account_settings", type: "read" }, { key: "zone", type: "edit" }] as Key[],
  accountIds: ["c1fde68c7bcc44588cbb6ddbc16d6480", "e6d2666161e84845a636613608cee8d5"],
};

export type Scope = "dns" | "redirects" | "settings" | "email";
/** Optional groups of operations a token can be made for. */
export const SCOPES: { id: Scope; title: string; detail: string; permissions: string[]; userKeys: Key[]; accountIds: string[] }[] = [
  { id: "dns", title: "DNS records & DMARC records", detail: "Add, edit and delete records, Quick TXT, DMARC", permissions: ["DNS: Edit"],
    userKeys: [{ key: "dns", type: "edit" }], accountIds: ["4755a26eedb94da69e1066d98aa820be"] },
  // Single Redirect has no documented short key for user templates, so two likely names are listed.
  { id: "redirects", title: "Redirects", detail: "Redirect Rules: whole domain, www, custom", permissions: ["Single Redirect: Edit"],
    userKeys: [{ key: "single_redirect", type: "edit" }, { key: "dynamic_url_redirects", type: "edit" }], accountIds: ["74e1036f577a48528b78d2413b40538d"] },
  { id: "settings", title: "SSL/TLS & DMARC Management", detail: "SSL/TLS mode, HTTPS, TLS version, Cloudflare DMARC Management", permissions: ["Zone Settings: Edit"],
    userKeys: [{ key: "zone_settings", type: "edit" }], accountIds: ["3030687196b94b638145a3953da2b699"] },
  // ID read from the account permission group list on 2026-12-20. No documented short key for user
  // templates; the dashboard silently drops it if this guess is wrong, and the connect page says to add it by hand.
  { id: "email", title: "Email Sending onboarding", detail: "Onboard domains to Cloudflare Email Sending (does not send mail)", permissions: ["Email Sending: Edit"],
    userKeys: [{ key: "email_sending", type: "edit" }], accountIds: ["5df633d6b41c42bcaf5b4a62b9d14b64"] },
];
export const ALL_SCOPES: Scope[] = SCOPES.map((s) => s.id);

const chosen = (scopes: Scope[]) => SCOPES.filter((s) => scopes.includes(s.id));

/** Permission names (as on Cloudflare's token page) needed for the chosen operations. */
export const permissionsFor = (scopes: Scope[]) => [...BASE.permissions, ...chosen(scopes).flatMap((s) => s.permissions)];

const q = (o: Record<string, string>) =>
  Object.entries(o)
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join("&");

/** User-token template URL (all accounts, all zones) for the chosen operations. */
export const userTokenUrl = (scopes: Scope[]) =>
  "https://dash.cloudflare.com/profile/api-tokens?" +
  q({ permissionGroupKeys: JSON.stringify([...BASE.userKeys, ...chosen(scopes).flatMap((s) => s.userKeys)]), accountId: "*", zoneId: "all", name: TOKEN_NAME });

/** Account-token template URL for the chosen operations; the dashboard asks which account. */
export const accountTokenUrl = (scopes: Scope[]) =>
  "https://dash.cloudflare.com/?to=/:account/api-tokens&" +
  q({ permissionGroupKeys: JSON.stringify([...BASE.accountIds, ...chosen(scopes).flatMap((s) => s.accountIds)].map((key) => ({ key, type: "edit" }))), name: TOKEN_NAME });

export const USER_TOKEN_TEMPLATE_URL = userTokenUrl(ALL_SCOPES);
export const ACCOUNT_TOKEN_TEMPLATE_URL = accountTokenUrl(ALL_SCOPES);
