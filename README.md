# Proxify

[![CI](https://github.com/marcuscodewriter/proxify/actions/workflows/ci.yml/badge.svg)](https://github.com/marcuscodewriter/proxify/actions/workflows/ci.yml)

A cross-platform desktop app (Windows, macOS, Linux) for routing any application through private residential and mobile proxies, plus the **Proxify server** that handles accounts, subscriptions and the proxy network behind it.

Customers only ever deal with Proxify: they create a Proxify account, pick a monthly plan, save proxies and switch them on per application. The server uses one team key with the upstream proxy network, gives every customer their own traffic-limited proxy account sized to their plan, and bills them through Stripe.

![Applications](docs/screenshots/applications.png)

## Features

**Applications: one switch per app**
- Auto-detects installed browsers (Chrome, Edge, Brave, Chromium, Vivaldi, Opera, Firefox) and Telegram.
- **Per-window proxies.** Each browser can have any number of proxied windows, each with its own proxy, cookies and logins, its own on/off switch and live stats. A window's proxy can be changed while it runs; open connections are dropped so it reconnects on the new IP straight away. Windows or tabs opened from inside one (Ctrl+N, links) stay on that window's proxy, because a browser applies one proxy per profile. Custom apps work the same way with multiple instances.
- Proxied windows run in isolated profiles with WebRTC leak protection. The normal browser profile is untouched.
- **System-wide proxy** for everything that follows the OS proxy settings. Original settings are backed up and restored when switched off or on quit.
- **Custom apps**: any executable, launched with `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY` and optional arguments (`{port}`, `{proxy}` placeholders).
- **Local endpoints** for tools that take a proxy address (anti-detect browsers, scrapers): a fixed `127.0.0.1:port` with no password.
- Live active/inactive state, speed, connection count, recent destinations and errors per app. Quick toggles from the tray icon.

**Proxies**
- Residential and mobile, targeted by country, region, city or ZIP code, plus carrier.
- Rotating, sticky (60 seconds to 24 hours) or no-rotation sessions, and "New IP" to rotate a sticky session on demand.
- IP quality filter, HTTP or SOCKS5.
- **Test** shows the exit IP, location and latency; **Verify** runs a server-side location check and explains any mismatch.
- Saved proxies sync to the customer's Proxify account, so they appear on every device they sign in on.

**Account and billing**
- No sign-in wall: the app opens in browse mode so people can look around, see pricing, find their installed apps and change settings first. Anything that needs an account offers sign-in in a pop-up, and an action started before signing in (like choosing a plan) continues afterwards. The header always has Sign in, or an account menu with Sign out.
- Sign up / sign in with email and password, Google or GitHub (each button appears when its credentials are set on the server). Email sign-ups tick an "I agree to the Terms of Service and Privacy Policy" box; the server records the time and Terms version, and asks everyone again when `TERMS_VERSION` changes. New accounts verify their email with a 6-digit code before buying, and "Forgot password?" resets the password with an emailed code (signing out other devices).
- Automatic updates: installed copies check for new versions every few hours, download them in the background, and offer "Restart now" (Settings → Updates).
- Monthly plans and one-off traffic boosts, paid on a Stripe checkout page; "Manage billing" opens the Stripe customer portal.
- Dashboard with traffic left this month, plan status, 24-hour usage chart and top domains.

| | |
|---|---|
| ![Browse mode](docs/screenshots/browse-mode.png) | ![Sign in](docs/screenshots/sign-in.png) |
| ![Dashboard](docs/screenshots/dashboard.png) | ![Account menu](docs/screenshots/account-menu.png) |
| ![Plans](docs/screenshots/plans.png) | ![My proxies](docs/screenshots/proxies.png) |
| ![Proxy editor](docs/screenshots/proxy-editor.png) | ![Verify](docs/screenshots/verify.png) |

## How it works

```
Desktop app ──(email/password, session token)──► Proxify server ──(team key)──► proxy network API
     │                                                 │
     │◄── per-customer upstream credentials ───────────┘
     ▼
App ──(no auth)──► 127.0.0.1 relay ──(customer's proxy account)──► proxy gateway
```

- **Accounts.** The server stores users in SQLite (passwords hashed with scrypt, sessions as random bearer tokens).
- **Plans.** When a customer's subscription becomes active, the server creates a proxy sub-account for them with a traffic limit equal to their plan. Each renewal resets their usage; traffic boosts raise the limit for the current period. If the subscription lapses, the limit is set to zero and the app shows "Choose a plan".
- **Connecting.** The desktop app asks the server for upstream credentials for a saved proxy. The server builds the targeting username (country, city, session, TTL, filter…) from the customer's own sub-account, so customers can never use more than they paid for, and their usage shows up separately.
- **Relay.** Most applications can't send a proxy username and password, so for each enabled app or window the desktop app runs a small relay on `127.0.0.1` that adds the credentials. Transient gateway errors (HTTP 502/503/504 on CONNECT) are retried once; a single unreachable site is shown as a warning on the app card and does not stop the proxy.

## Running the Proxify server

Requires Node.js 22.5+ (uses the built-in `node:sqlite`).

```bash
npm install
PROVIDER_API_KEY=<team key> npm run server
```

That starts the server on port 8787 in **test billing mode**: checkouts open a local "simulated payment" page and nothing is charged. Use it to try the whole flow end to end.

| Variable | Purpose |
|---|---|
| `PROVIDER_API_KEY` | **Required.** The team API key for the upstream proxy network. Only the server sees it. |
| `GATEWAY_HOST` | Hostname handed to the desktop app (and shown by "Copy"). Create a DNS CNAME such as `gate.yourdomain.com` pointing at the provider's gateway and set it here, so customers only ever see your domain. |
| `BILLING_MODE` | `dev` (default, simulated payments) or `stripe`. |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | Required with `BILLING_MODE=stripe`. |
| `DATA_KEY` | 32-byte key (64 hex chars) that encrypts customers' proxy passwords at rest. Required with Stripe; in dev mode one is generated in the data folder. |
| `PUBLIC_URL` | Public base URL of the server, used for checkout return pages. Default `http://127.0.0.1:<PORT>`. |
| `PORT`, `DATA_DIR` | Listen port (default 8787) and where the SQLite database lives (default `server/data`). |
| `MAIL_PROVIDER`, `MAIL_API_KEY`, `MAIL_FROM` | Sends email verification and password reset codes. `resend` or `postmark` (required with Stripe billing); the default `console` prints codes to the server log. |
| `GOOGLE_*`, `GITHUB_*` | Credentials for the "Continue with Google / GitHub" buttons (see `server/.env.example` and [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) part 3.11). In test billing mode, unset providers show a simulated sign-in page. |
| `TERMS_VERSION`, `WEBSITE_URL` | Current Terms version (change it when you edit the Terms to re-ask everyone) and where `/terms` and `/privacy` live (default `PUBLIC_URL`). |
| `BACKUP_S3_*`, `BACKUP_INTERVAL_HOURS` | Encrypted off-site database backups to Cloudflare R2, Backblaze B2 or any S3-compatible bucket ([docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) part 7). Restore with `npm run backup:open`. |
| `HOST` | Interface to listen on (default `127.0.0.1`; `0.0.0.0` automatically on Railway). Use `0.0.0.0` only inside a container. |
| `TRUST_PROXY` | Number of reverse proxies in front of the server (Caddy, nginx or Railway = `1`, the default on Railway), so rate limits use each customer's real IP from `X-Forwarded-For`. |
| `DOWNLOADS_URL` | Where the installers and `latest*.yml` update files are hosted, ending in `/`. The download website links its buttons there, and the app's auto-updater reads `<PUBLIC_URL>/v1/updates/`, which redirects there. |
| `PLANS_FILE` | Optional JSON file overriding the plan catalog (same shape as `DEFAULT_CATALOG` in `server/src/plans.ts`). |
| `ADMIN_TOKEN` | Enables the admin page at `<PUBLIC_URL>/admin`: totals and provider balance, customer search, granting or taking back pay-as-you-go GB, bans (signs the customer out and changes their proxy password), marking email verified, sign-out everywhere, an action log, and "Back up now". |

Generate a data key with:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

### Going live with Stripe

1. Set `BILLING_MODE=stripe`, `STRIPE_SECRET_KEY`, `DATA_KEY` and `PUBLIC_URL` (an HTTPS address that reaches the server).
2. In the Stripe dashboard, add a webhook endpoint at `<PUBLIC_URL>/v1/stripe/webhook` for `checkout.session.completed`, `invoice.paid`, `customer.subscription.updated` and `customer.subscription.deleted`, and put its signing secret in `STRIPE_WEBHOOK_SECRET`.
3. Enable the customer portal in Stripe (Settings → Billing → Customer portal).

Prices come from the plan catalog, so no Stripe products need to be created by hand.

### Pricing

| Plan | Traffic | Price / month | Per GB |
|---|---|---|---|
| Starter | 5 GB | $25 | $5.00 |
| Pro | 20 GB | $85 | $4.25 |
| Business | 50 GB | $199 | $3.98 |
| Scale | 150 GB | $529 | $3.53 |
| Boost (one-off, plan holders) | 5 GB / 25 GB | $27 / $109 | $5.40 / $4.36 |
| Pay as you go (never expires) | 1 / 5 / 10 / 25 GB | $6.50 / $30 / $55 / $125 | $6.50 / $6.00 / $5.50 / $5.00 |

Pay-as-you-go credit needs no subscription. Customers with a plan spend their monthly traffic first, and leftover pay-as-you-go credit survives renewals, plan changes and cancellations.

Each price covers the network's monthly rate ($3.45/GB at 40 GB, $2.85/GB at 200 GB, $2.20/GB at 1 TB), Stripe (2.9% + 30¢ per payment, 0.7% for subscriptions, +1.5% on foreign cards, $15 per dispute) and a 2% reserve for refunds and chargebacks. At $2.85/GB every plan keeps a 13–36% margin even if customers use all their traffic; unused traffic rolls over on the team account, so real margins are higher. Once the team account reaches 1 TB a month ($2.20/GB), margins are 32–49%, which leaves room to cut prices or negotiate a custom rate. Change prices in a `PLANS_FILE` without touching code.

### Hosting

**[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) is the full step-by-step guide to going live**: Cloudflare DNS for a Namecheap domain, the branded gateway hostname, deploying to Railway from GitHub with a persistent volume (or a VPS with systemd and Caddy), Stripe, where user data is stored and how to back it up, a go-live checklist, building and code-signing installers for every platform, and the download website.

The repository imports into Railway as-is: `Dockerfile` and `railway.json` build one service that runs the API and serves the download website from `website/`, with the database on a volume mounted at `/data`. VPS files are in `deploy/`; every server variable is documented in `server/.env.example`.

Point the desktop app at your server by building with `MAIN_VITE_API_URL=https://api.yourdomain.com` (in the environment or a `.env` file in the project root).

## Desktop app development

```bash
npm install
npm run dev          # desktop app with hot reload
npm test             # relay, proxy-string and server tests
npm run typecheck
```

To run everything locally without a real team key, use the bundled mock network:

```bash
node scripts/mock-provider.mjs
PORT=8790 PROVIDER_API_KEY=demo-key PROVIDER_API_BASE=http://127.0.0.1:4545 npm run server
PROXIFY_API_URL=http://127.0.0.1:8790 npm run dev
```

On Windows PowerShell, set the variables with `$env:NAME='value'` first. Email verification and password reset codes are printed in the server's console while `MAIL_PROVIDER` is unset.

### Building installers

```bash
npm run dist:win     # NSIS installer (x64, arm64) + portable .exe
npm run dist:mac     # .dmg + .zip (x64, arm64), must be built on macOS
npm run dist:linux   # AppImage + .deb
```

Output goes to `dist/` with fixed names (for example `Proxify-Setup-x64.exe`) so download links never go stale. `.github/workflows/release.yml` builds all three platforms on GitHub Actions and signs them when the secrets described in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) are set. Unsigned macOS builds must be allowed once under System Settings → Privacy & Security → Open Anyway (or with `xattr -cr /Applications/Proxify.app`). Regenerate the app and tray icons from `src/renderer/src/assets/logo.svg` with `npm run icons`.

### Project layout

| Path | Purpose |
|---|---|
| `server/src/app.ts` | Proxify HTTP API (auth, billing, profiles, proxy credentials, verify) |
| `server/src/accounts.ts` | Plan → traffic limit, sub-account provisioning and renewal |
| `server/src/oauth.ts`, `server/src/social.ts`, `src/main/oauth.ts` | Sign in with Google / GitHub: provider integrations, account linking, and the desktop loopback handoff |
| `server/src/admin/` | The admin page (plain HTML + JS served at `/admin`) |
| `server/src/backup.ts`, `server/src/restore-backup.ts` | Encrypted off-site backups (S3 Signature V4 upload) and the restore tool |
| `src/main/updater.ts` | Auto-update through `electron-updater` |
| `server/src/codes.ts`, `server/src/mail.ts` | Emailed verification and password reset codes; Resend / Postmark senders |
| `server/src/billing/` | Stripe checkout, portal and webhooks; simulated billing for testing |
| `server/src/providers/` | Upstream proxy network integration |
| `src/main/proxify.ts` | Desktop client for the Proxify API |
| `src/main/relay.ts` | Local HTTP + SOCKS5 relay to the authenticated upstream |
| `src/main/manager.ts` | Starts/stops relays and apps, tracks live stats |
| `src/main/apps.ts` | App detection and launching per platform |
| `src/main/systemProxy.ts` | OS proxy backup / enable / restore (Windows, macOS, GNOME, KDE) |
| `src/shared/` | Types and proxy-string helpers shared by the app and server |
| `src/renderer/` | React UI |

## Notes and limits

- System-wide proxy on Linux supports GNOME and KDE; other desktops can use a local endpoint.
- Apps that ignore both proxy settings and environment variables (some games, UDP-based apps) can't be proxied this way; use a local endpoint in apps that have their own proxy setting.
- If you quit while proxies are active, the app asks first and then restores your system proxy settings.
