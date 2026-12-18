# CF Bulk Manager

Manage many Cloudflare domains at once from your browser: add domains in bulk
and get their nameservers, bulk-edit DNS records, and set up redirects with
Redirect Rules.

**Not made by or affiliated with Cloudflare.** It is an open-source tool that
uses Cloudflare's public API with credentials you provide.

Status: early development. Milestone 1 (connect, app shell, Activity log) is
done; domains, DNS and redirects follow.

## How your credentials are handled

- You connect with your own Cloudflare API token (recommended) or e-mail +
  Global API key.
- They stay in your browser: in this tab only by default, or on this device
  if you tick "Remember on this device". Disconnect wipes them.
- The page sends them with each request to this site's Worker, which passes
  them to `api.cloudflare.com` for that one call and keeps nothing. It has no
  database, no logs of requests, and no accounts of its own.
- The page loads nothing from other sites, and the Worker refuses calls from
  other websites.
- A hosted copy is only as trustworthy as whoever runs it. Use a token
  limited to what the app needs, or deploy your own copy.

## Deploy your own copy

You need Node.js 22.19 or newer (Wrangler requires it) and a free Cloudflare account.

```sh
git clone <this repository>
cd cf-bulk-manager
npm install
npx wrangler login
npm run deploy
```

Wrangler prints the address of your copy. Nothing else needs configuring.

## Develop

```sh
npm install
npm run dev        # local dev server
npm test           # all tests (Worker tests run in the Workers runtime)
npm run typecheck
npm run build && npm run preview   # the production build, locally
```

Tests use a mocked Cloudflare API only; they never call the real API.

## Licence

MIT. See [LICENSE](LICENSE).
