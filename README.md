# CF Bulk Manager

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/amanjuman/cloudflare-bulk-operation)
[![Tests](https://github.com/amanjuman/cloudflare-bulk-operation/actions/workflows/ci.yml/badge.svg)](https://github.com/amanjuman/cloudflare-bulk-operation/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-black.svg)](LICENSE)

Manage many Cloudflare domains at once, from your browser. Add domains in
bulk, edit DNS across hundreds of domains, copy one domain's DNS to another,
fix TXT and SPF records, roll out DMARC, change SSL/TLS settings, set up
redirects and onboard domains to Cloudflare Email Sending, all with a
preview before anything changes.

It is a small open-source web app that runs on Cloudflare Workers (free plan
is enough). You connect with your own Cloudflare API token; there is no
database, no sign-up and no tracking.

**Not made by or affiliated with Cloudflare.** It uses Cloudflare's public
API with credentials you provide.

![Connect page](.github/screenshots/connect.png)

| Domains | Copy DNS to other domains |
| --- | --- |
| ![Domains](.github/screenshots/domains.png) | ![Copy DNS](.github/screenshots/copy-dns.png) |

## What it does

- **Domains:** list every domain across all your accounts with status,
  nameservers, plan and account; search, filter, sort, group; copy
  nameservers; export CSV or Excel. Add domains in bulk (paste a list) and
  get their nameservers, optionally importing existing DNS records. The
  account's usual nameserver pair is shown, and added domains are grouped by
  the pair Cloudflare gave them, with any that differ flagged, so each group
  can be set at the registrar in one go. Pause,
  unpause, development mode on/off, and remove (with a typed confirmation).
- **DNS:** pick domains, load their records, then add records to all of them
  at once, quick add/delete by pattern, quick TXT, find and replace, edit or
  delete selected records, edit a record in its own row (pencil or
  double-click), or import a CSV. Changes are staged first: review them
  under Pending changes, see the preview, then apply with progress,
  pause/stop and retry of failures.
- **Copy DNS:** copy one domain's records to as many others as you like, in
  one form: search for the domain to copy from, tick the records, paste the
  domains to copy to (one per line), then review and apply. Names that are
  not in your Cloudflare account are listed and left out. The old domain's
  name in values becomes the new one (including Microsoft 365's dashed form,
  e.g. `a-com.mail.protection.outlook.com`), extra `old → new` pairs can be
  added, every value can be edited, and records that only belong to the old
  domain (ownership verification codes, DKIM keys, Cloudflare Email
  Routing/Sending records) are left out unless ticked. SPF and DMARC replace
  the new domain's own rather than doubling up. The DNS page's **Copy to
  other domains** button opens the same form, copying only the records you
  selected. Nothing is sent until you press Apply on the preview page.
- **TXT & SPF check:** load domains and get a list of TXT problems with
  ready fixes: values not in quotes (Cloudflare now expects them; values
  over 255 characters, such as DKIM keys, are split into quoted parts),
  several SPF records on one name merged into one, several DMARC records
  reduced to one, identical duplicates removed. Suggestions (offered
  unticked): SPF ending in +all or ?all, and -all where DMARC is missing or
  p=none (-all is fine with DMARC quarantine or reject). Warnings: ptr, more
  than 10 DNS lookups counted through every include:, includes that no
  longer have SPF, MX records pointing to hosts that do not exist, domains
  that handle mail without DMARC or DKIM, and a DMARC record outside
  `_dmarc`. The live lookups go from this app's Worker to Cloudflare's public
  resolver (cloudflare-dns.com) with only the host name and record type. Different TXT
  records are never merged into one: receivers would read them as a single
  joined value.
- **DMARC:** load domains to see their DMARC records and which have none,
  then set policy, report addresses (`{domain}` becomes each domain) and
  alignment for all of them. Existing records can be replaced or left alone;
  report addresses already there (such as Cloudflare DMARC Management) are
  kept by default. Cloudflare DMARC Management can be turned on or off for
  the loaded domains, with each domain's status shown; filter to the domains
  where it is off (or on), tick the ones you want, or act on all shown.
- **Email Sending:** onboard many domains (or a subdomain of each, e.g.
  `mail.`) to Cloudflare Email Sending. Each domain's status is shown; a
  preview runs Cloudflare's own dry run, lists the DNS records it uses and
  skips domains that need manual cleanup first (e.g. an MX record of another
  mail provider). Onboarding adds the missing records; sending can be turned
  off again. This does not send mail and is separate from Email Routing.
  Needs the optional Email Sending: Edit permission.
- **SSL/TLS:** every domain's SSL/TLS mode, Always Use HTTPS, Automatic HTTPS
  Rewrites and minimum TLS version in one table; change any of them on the
  selected domains. The preview lists only real changes (current → new).
- **Redirects** (Cloudflare Redirect Rules, not Page Rules): whole domain to
  a URL (keeping the path), www → root, root → www, or custom conditions.
  Choose what happens when a domain already has the same redirect. Missing
  DNS records can get a proxied placeholder; unproxied ones are flagged.
  List, delete and copy existing rules to other domains.

Nothing is sent to Cloudflare until you have seen a preview and confirmed.

## The token it needs

Create a token on Cloudflare's [API tokens page](https://dash.cloudflare.com/profile/api-tokens),
or use the "Create a user token" / "Create an account token" buttons on the
app's connect page, which open Cloudflare's form already filled in.

| Permission | Level | Used for |
| --- | --- | --- |
| Account → Account Settings | Read | listing your accounts |
| Zone → Zone | Edit | listing, adding, removing, pausing domains |
| Zone → DNS | Edit | DNS records, DMARC, and the DNS import when adding domains |
| Zone → Single Redirect | Edit | redirects |
| Zone → Zone Settings | Edit | SSL/TLS settings, development mode, Cloudflare DMARC Management |
| Account → Email Sending | Edit | Optional: the Email Sending page |

A **user token** (from your profile) can cover several accounts at once; an
**account token** covers one account. After connecting, the app checks each
permission with read-only calls and tells you what is missing, with a link
to edit that token.

## How your credentials are handled

- You connect with your own Cloudflare API token (recommended) or e-mail +
  Global API key.
- They stay in your browser: in this tab only by default, or on this device
  if you tick "Remember on this device". Disconnect wipes them.
- If you work for several companies, you can tick "Save this key in this
  browser" and give it a company name. Saved keys are listed on the connect
  page (one click to connect) and in the side menu under **Switch company**.
  They are kept as-is in this browser's local storage, without a password,
  until you press **Forget**; Disconnect does not remove them. Anyone using
  that browser profile can use them, so only save keys on your own computer.
  Nothing is saved unless you tick the box.
- The page sends them with each request to this site's Worker, which passes
  them to `api.cloudflare.com` for that one call and keeps nothing. It has no
  database, no logs of requests, and no accounts of its own.
- The page loads nothing from other sites, and the Worker refuses calls from
  other websites.
- A hosted copy is only as trustworthy as whoever runs it. Use a token
  limited to what the app needs, or deploy your own copy.

## Deploy your own copy

### One click

Press **Deploy to Cloudflare** at the top of this page. Cloudflare copies this
repository to your GitHub or GitLab account, builds it and deploys it as a
Worker in your Cloudflare account. Future pushes to your copy deploy
automatically. Nothing needs configuring: there are no secrets or
environment variables.

### From the command line

You need Node.js 22.19 or newer and a free Cloudflare account.

```sh
git clone https://github.com/amanjuman/cloudflare-bulk-operation.git
cd cloudflare-bulk-operation
npm install
npx wrangler login
npm run deploy
```

Or, without `wrangler login`, set `CLOUDFLARE_API_TOKEN` (a token with
"Workers Scripts: Edit") and `CLOUDFLARE_ACCOUNT_ID` in the environment
before `npm run deploy`.

Wrangler prints the address of your copy, e.g.
`https://cloudflare-bulk-operation.<your-subdomain>.workers.dev`. To use your own
domain, add a [custom domain](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/)
to the Worker in the Cloudflare dashboard.

To update later: `git pull && npm install && npm run deploy` (one-click
copies update when you sync your repository).

## Develop

```sh
npm install
npm run dev        # local dev server
npm test           # all tests (Worker tests run in the Workers runtime)
npm run typecheck
npm run build && npm run preview   # the production build, locally
```

Tests use a mocked Cloudflare API only; they never call the real API.

Built with React and Vite for the page and Hono for the Worker
(`worker/`), which only passes calls through to `api.cloudflare.com`.

## Contributing

Issues and pull requests are welcome. Please run `npm run typecheck` and
`npm test` before opening a pull request, and add tests for new behaviour.

## Security

If you find a security problem, please report it privately through
[GitHub's security advisories](https://github.com/amanjuman/cloudflare-bulk-operation/security/advisories/new)
rather than in a public issue.

## Licence

MIT. See [LICENSE](LICENSE).
