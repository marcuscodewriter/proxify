# Taking Proxify live

This guide takes you from "it runs on my PC" to "customers download it from my website and pay for it."
Every place that says `proxifyme.app` means the domain you bought.

The recommended setup is **Railway** for the server (imported straight from GitHub, with a persistent volume for the database) and **Cloudflare** for DNS. One Railway service runs both the API (`api.proxifyme.app`) and the download website (`proxifyme.app`). A regular Linux VPS also works; see the appendix.

| Part | What you end up with |
| --- | --- |
| 1. Domain and DNS | Cloudflare DNS for your Namecheap domain, with the old default records cleaned up |
| 2. Branded gateway | Customers see `gate.proxifyme.app`, never the provider's host |
| 3. Server on Railway | The API at `https://api.proxifyme.app` and the website at `https://proxifyme.app`, with the database on a volume |
| 4. Stripe | Real payments that automatically provision proxy accounts |
| 5. Where data lives | What is stored, where, how it is protected and backed up |
| 6. Go-live checklist | Everything to tick off before taking money |
| 7. Building installers | Test builds for Windows, macOS, and Linux |
| 8. Code signing | Installers that open without security warnings |
| 9. Download website | Installer hosting and the download page |
| 10. Shipping updates | How to release a new version |
| Appendix | Hosting on your own VPS instead of Railway |

---

## How the pieces fit together

```
 Customer's computer                       Your infrastructure                       Upstream provider
 ───────────────────                       ───────────────────                       ─────────────────
 Web browser ─────── HTTPS ─────────────▶ proxifyme.app  ─┐
   (download page)                                        │  one Railway service:
                                                          ├─ Proxify server + website
 Proxify desktop app ── HTTPS ──────────▶ api.proxifyme.app ─┘  SQLite database on a volume ── API ──▶ provider API
   │  (sign in, plans, saved proxies)                           Stripe webhooks                   (sub-users, usage)
   │
   └─ browsers/apps ─▶ local relay ── proxy ─▶ gate.proxifyme.app ── DNS CNAME ──────────────────▶ provider gateway
                       (127.0.0.1)                                                                ─▶ residential IP
```

- The **server** handles accounts, billing, settings, and serves the download website. It is the only thing you host.
- **Proxy traffic** never passes through your server. It goes straight from the customer to the provider's gateway, reached through your branded hostname. That keeps hosting cheap: the server uses very little CPU and bandwidth.

---

## 1. Domain and DNS (Namecheap + Cloudflare)

### 1.1 Moving DNS to Cloudflare

You bought the domain at Namecheap and switched its nameservers to Cloudflare. That's the right setup: Namecheap stays the registrar (you renew there), and Cloudflare answers all DNS questions. Check that it took:

1. **Namecheap → Domain List → Manage → Nameservers** should say **Custom DNS** with the two Cloudflare nameservers (for example `ada.ns.cloudflare.com` and `bob.ns.cloudflare.com`).
2. **Namecheap → Advanced DNS → DNSSEC** should be **off**. If it was on when you switched, the domain can fail to resolve. You can turn DNSSEC on later from Cloudflare (**DNS → Settings → DNSSEC**), which gives you a DS record to paste back into Namecheap.
3. **Cloudflare → your domain → Overview** should say **Active**. It can take from minutes to a day after the nameserver change.

From now on, **every DNS change happens in Cloudflare**. Namecheap's "Advanced DNS" page no longer does anything.

### 1.2 Delete the records Cloudflare imported

When you added the domain, Cloudflare copied whatever records Namecheap had, which for a new domain are **parking and email-forwarding defaults**. Go to **Cloudflare → DNS → Records** and delete these:

| Type | Name | Content looks like | Why delete it |
| --- | --- | --- | --- |
| A | `proxifyme.app` (`@`) | `192.64.119.x` or similar | Namecheap's parking page. Conflicts with your Railway record. |
| CNAME | `www` | `parkingpage.namecheap.com` | Same parking page |
| MX | `proxifyme.app` | `eforward1.registrar-servers.com` … `eforward5` | Namecheap email forwarding. It only works with Namecheap's own DNS, so it's dead now. |
| TXT | `proxifyme.app` | `v=spf1 include:spf.efwd.registrar-servers.com ~all` | The SPF record for that dead forwarding |

**Delete everything that points at Namecheap** (`registrar-servers.com`, `parkingpage.namecheap.com`, `192.64.119.*`). If you are unsure about a record, it's safe to delete: nothing of yours depends on it yet. The only records you should keep are ones **you** added on purpose.

**Receiving email at your domain** (for `support@proxifyme.app`): use **Cloudflare → Email → Email Routing**, which is free. It adds its own MX and TXT records automatically and forwards mail to your Gmail or Outlook. This doesn't conflict with Resend (part 3.10), which sends from the `send.proxifyme.app` subdomain.

### 1.3 Where are my server's IPv4 and IPv6 addresses?

**On Railway, you don't have any, and you don't need them.** Railway runs your app behind its own shared edge network, so it never gives you a fixed IPv4 or IPv6 address. Instead, when you add a custom domain to your service, Railway shows you a **CNAME target** such as `abc123xy.up.railway.app`. You create CNAME records pointing at that name, and Railway routes the traffic to your service. If Railway ever moves your app, the target keeps working.

So there are **no A or AAAA records** in this setup. (If you host on a VPS instead, the VPS provider shows its IPv4 and IPv6 on the server's overview page, and you'd create A and AAAA records; see the appendix.)

### 1.4 The records you will create

Here's the complete list. You get the Railway values in part 3.6, the gateway in part 2, and the email records in part 3.10.

| Type | Name | Content | Proxy status | Purpose |
| --- | --- | --- | --- | --- |
| CNAME | `@` (shows as `proxifyme.app`) | the target Railway shows for `proxifyme.app` | **DNS only (grey cloud)** | Website |
| CNAME | `api` | the target Railway shows for `api.proxifyme.app` | **DNS only** | API for the desktop app |
| AAAA | `www` | `100::` | **Proxied (orange cloud)** | Redirect only; does **not** use a Railway domain slot (part 3.6) |
| TXT | as Railway shows, if it asks (for example `_railway-verify.api`) | as Railway shows | DNS only | Proves to Railway that you own the domain |
| CNAME | `gate` | `gate.nodemaven.com` | **DNS only** | Branded proxy gateway |
| TXT / MX | exact names from Resend, for example `send`, `resend._domainkey` | exact values from Resend | DNS only | Lets verification and reset emails reach inboxes |
| TXT | `_dmarc` | `v=DMARC1; p=none; rua=mailto:you@proxifyme.app` | DNS only | Tells inbox providers how to treat mail that fails checks |
| MX / TXT | added automatically by Email Routing | | | Optional: receive `support@` mail |
| CNAME | `downloads` | created by R2 (part 9, option B) | Proxied | Optional: installer downloads |

Cloudflare allows a CNAME on the root (`@`) and turns it into an address answer automatically ("CNAME flattening"), so the root record works like any other.

**Railway Hobby plan:** you get **two custom domains** per service. Use them for `api.proxifyme.app` and `proxifyme.app`. The free `….up.railway.app` address does not count. Handle `www` with a Cloudflare redirect instead of adding it on Railway (part 3.6).

**Why grey cloud (DNS only)?**

- **`gate` must be grey.** Cloudflare's orange-cloud proxy only carries web traffic on ports 80/443. Proxy connections on ports 8080 and 1080 would fail.
- **Keep `@` and `api` grey.** Railway already provides HTTPS certificates and DDoS protection, and the server is configured for exactly one proxy in front of it (Railway's edge) so it can read each customer's real IP for rate limiting. Orange cloud adds a second proxy and would make every customer look like a Cloudflare address. If you ever want orange on those two, turn it on for **both** together, set **SSL/TLS → Full (strict)**, and set `TRUST_PROXY=2` in Railway.
- **`www` is the exception:** it must be orange so Cloudflare can redirect it without using a Railway domain.

---

## 2. Branded gateway hostname

### 2.1 What the gateway hostname is and where customers would see it

The proxy credentials the server hands out look like this:

```
host:     gate.nodemaven.com      ← provider's name (default)
port:     8080 (HTTP) or 1080 (SOCKS5)
username: <customer-sub-user>-country-us-sid-...-ttl-1h
password: <customer's password>
```

The desktop app's local relay uses these invisibly, but the host is visible in two places:

- **Copy proxy string / Copy curl** in the Proxies tab and the Sessions window. Customers paste these into other tools.
- Anyone inspecting their own network traffic, for example with Wireshark or a firewall log.

The server reads the host from one setting, `GATEWAY_HOST`. Point a hostname you own at the provider's gateway, set `GATEWAY_HOST` to it, and every credential the server issues uses your name.

### 2.2 Choose how to point your hostname

| Option | What the customer sees | Cost | Maintenance | Recommendation |
| --- | --- | --- | --- | --- |
| **A. DNS CNAME** | `gate.proxifyme.app` in every string and app | Free | None | **Start here** |
| B. A records to the provider's IPs | `gate.proxifyme.app`, and DNS lookups don't reveal the provider | Free | Breaks silently if the provider changes IPs | Not recommended |
| C. Your own TCP relay (HAProxy) | `gate.proxifyme.app`, and nothing about the provider is visible anywhere | All proxy traffic passes through your server (bandwidth bills, extra latency, a single point of failure) | High | Only later, if hiding the provider completely becomes a business requirement |

With option A, a technically curious customer who runs `nslookup gate.proxifyme.app` will see the CNAME target. Ordinary customers never will. Almost every proxy reseller works this way.

### 2.3 Set it up (option A)

1. **Cloudflare → DNS → Add record**
   - Type: `CNAME`
   - Name: `gate`
   - Target: `gate.nodemaven.com`
   - Proxy status: click the orange cloud so it turns **grey (DNS only)**
   - TTL: Auto
   - Save.

2. **Check that it resolves** (allow a minute or two):

   ```powershell
   nslookup gate.proxifyme.app
   # Should show: gate.proxifyme.app  canonical name = gate.nodemaven.com  and then IP addresses
   ```

3. **Check that the gateway accepts connections through your name.** In the Proxify app, use **Copy proxy string** on any proxy, swap the host for `gate.proxifyme.app`, and run:

   ```powershell
   curl.exe -x "http://USERNAME:PASSWORD@gate.proxifyme.app:8080" https://ipinfo.io/json
   ```

   You should get JSON describing a residential IP in the country you picked. This works because the proxy protocol never checks which hostname you used to reach it. Only the IP address matters, and the CNAME resolves to the same IPs.

4. **Tell the server to use it.** In Railway's variables (part 3.4), set `GATEWAY_HOST=gate.proxifyme.app`. Every credential issued from then on, including the desktop app's relays and the copy buttons, uses `gate.proxifyme.app`. Desktop apps pick it up the next time they connect. Nothing needs rebuilding.

### 2.4 Option C, for later: your own relay

If you ever need to hide the provider completely, run HAProxy on a VPS near the provider's gateway, forwarding raw TCP. (Railway can't do this: it only routes web traffic to your service, not arbitrary ports.)

```haproxy
# /etc/haproxy/haproxy.cfg (excerpt)
frontend http_proxy
    bind :8080
    mode tcp
    default_backend upstream_http
backend upstream_http
    mode tcp
    server nm gate.nodemaven.com:8080 resolvers dns check
frontend socks_proxy
    bind :1080
    mode tcp
    default_backend upstream_socks
backend upstream_socks
    mode tcp
    server nm gate.nodemaven.com:1080 resolvers dns check
resolvers dns
    nameserver cf 1.1.1.1:53
```

Then point `gate` at that server with an A record. Budget for bandwidth: every GB your customers use crosses this server twice, in and out. Hetzner includes 20 TB per month on EU servers, but only 1 TB on US servers.

---

## 3. Host the server on Railway

### 3.1 What's already set up in this repository

The repository is ready to import. Railway reads these files automatically:

| File | What it does |
| --- | --- |
| `Dockerfile` | Builds a small Node 24 image with just the server (`server/src`, `src/shared`) and the website (`website/`). The server uses only Node's built-in modules, so there's no `npm install`. Sets `DATA_DIR=/data` for the volume. |
| `railway.json` | Tells Railway to build with the Dockerfile, check `/health` before switching traffic to a new deploy, restart on crashes, and only redeploy when server or website files change (desktop app changes don't trigger a redeploy). |
| `.dockerignore` | Keeps your local `.env` files, test database, and desktop app code out of the image |
| `website/` | The download website (part 9), served by the same server at `proxifyme.app` |

On Railway the server automatically listens on all interfaces and trusts one proxy hop (Railway's edge), so you don't need to set `HOST` or `TRUST_PROXY`.

### 3.2 Push the project to GitHub

The project's git remote is `github.com/marcuscodewriter/proxify`. Make sure the repository is **private** (it contains your business logic), then commit and push everything, including the new `Dockerfile`, `railway.json`, `.dockerignore`, and `website/` folder:

```powershell
cd C:\Users\thedu\Documents\proxy-manager
git add -A
git status          # check that no .env file or server/data folder is listed
git commit -m "Prepare Railway deployment"
git push
```

`.gitignore` already excludes `.env` files, `server/data/`, and signing keys. If `git status` ever lists one, stop and don't commit it.

### 3.3 Create the Railway project

1. Sign up at [railway.com](https://railway.com) with your GitHub account. The **Hobby** plan (about $5/month including $5 of usage) is enough to start; check current pricing.
2. **New Project → Deploy from GitHub repo**. If Railway asks, grant it access to the `proxy-manager` repository.
3. Pick `marcuscodewriter/proxify`. Railway finds `railway.json` and starts a first build from the `Dockerfile`.

**The first deploy will crash, and that's expected:** the server refuses to start without `PROVIDER_API_KEY`. You'll add the variables and the volume next, then it redeploys.

### 3.4 Set the variables

Generate the two secrets on your PC first:

```powershell
node -e "console.log('DATA_KEY=' + require('crypto').randomBytes(32).toString('hex'))"
node -e "console.log('ADMIN_TOKEN=' + require('crypto').randomBytes(32).toString('base64url'))"
```

**Save `DATA_KEY` in your password manager now** (see part 5.3).

In Railway, click the service → **Variables → Raw Editor**, and paste this, filling in your values:

```ini
PORT=8787
PUBLIC_URL=https://api.proxifyme.app
DATA_KEY=<64 hex characters from above>
ADMIN_TOKEN=<random string from above>
PROVIDER_API_KEY=<your team API key from the provider dashboard>
GATEWAY_HOST=gate.proxifyme.app
BILLING_MODE=dev
MAIL_PROVIDER=console
DOWNLOADS_URL=<where the installers live, see part 9; leave out until you have builds>
```

| Variable | Value |
| --- | --- |
| `PORT` | `8787`. The port Railway sends traffic to. |
| `PUBLIC_URL` | `https://api.proxifyme.app`. Used for Stripe return pages and sign-in callbacks. Until your domain is connected (part 3.6), you can use the `https://….up.railway.app` address Railway generates. |
| `DATA_KEY` | Encrypts proxy passwords in the database. **Never change it** after customers sign up. |
| `ADMIN_TOKEN` | Signs you in to the admin page at `https://api.proxifyme.app/admin` (part 5.6). Keep it in your password manager. |
| `PROVIDER_API_KEY` | Your team API key from the provider's dashboard |
| `GATEWAY_HOST` | `gate.proxifyme.app` (part 2) |
| `BILLING_MODE` | `dev` for the first smoke test (checkouts are simulated), then `stripe` (part 4) |
| `MAIL_PROVIDER` | `console` for the first smoke test, which prints codes to Railway's **Deploy Logs**. Then `resend` or `postmark` (part 3.10). |
| `DOWNLOADS_URL` | The folder your installers are in, for example `https://downloads.proxifyme.app/latest/` (part 9). While it's unset, the website shows "Downloads are coming soon." Installed apps also update themselves from this folder (part 10). |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | Part 4 |
| `MAIL_API_KEY`, `MAIL_FROM` | Part 3.10 |
| `GOOGLE_*`, `GITHUB_*` | Part 3.11 (optional) |
| `BACKUP_S3_*` | Part 5.4 (strongly recommended) |
| `TERMS_VERSION` | Leave unset until you change your Terms (part 6, Legal pages) |

Click **Update Variables**. Railway redeploys after every variable change; you can batch several edits before it does.

### 3.5 Attach the volume (the database lives here)

Without a volume, **every redeploy starts with an empty database** and every customer account disappears.

1. In the project canvas, right-click the service → **Attach Volume** (or press `Ctrl+K` and type "volume").
2. **Mount path:** `/data`
3. Railway redeploys. Open the deployment's **Deploy Logs**; you should see:

   ```
   Proxify server listening on 0.0.0.0:8787, public URL https://api.proxifyme.app (billing: dev)
   Data folder: /data, website: /app/website
   ```

The database file is `/data/proxify.db`. A volume lets the service run only one copy at a time, so each redeploy has a few seconds of downtime while the old copy stops and the new one starts. The desktop app retries automatically, and customers' proxied apps keep working during that time because proxy traffic doesn't go through the server.

### 3.6 Connect your domain

Railway's **Hobby** plan allows **two custom domains** per service. The generated `….up.railway.app` address is free and does not count. Use the two slots for `api.proxifyme.app` and `proxifyme.app`. Send `www` to Cloudflare so it redirects to the apex without using a third slot.

1. Service → **Settings → Networking → Public Networking**.
2. Click **Generate Domain** first (if there isn't one yet), so you have a working `https://<name>.up.railway.app` address for testing. If Railway asks for a port, enter `8787`.
3. **+ Custom Domain** → `api.proxifyme.app` → port `8787`. Railway shows a **CNAME** target (and possibly a **TXT** verification record).
4. **+ Custom Domain** → `proxifyme.app` → port `8787`. Do **not** add `www.proxifyme.app` on Hobby.
5. In **Cloudflare → DNS → Records**, add the Railway records as **DNS only (grey cloud)**:

   | Type | Name | Target | Proxy |
   | --- | --- | --- | --- |
   | CNAME | `api` | Railway's target for `api.proxifyme.app` | DNS only |
   | CNAME | `@` | Railway's target for `proxifyme.app` | DNS only |
   | TXT | as shown | as shown (only if Railway lists one) | DNS only |

6. Wait until Railway shows a green check next to each domain. It issues the HTTPS certificates automatically, usually within a few minutes.

7. **Redirect `www` at Cloudflare** (no Railway domain needed):

   1. **DNS → Add record**: Type `AAAA`, Name `www`, IPv6 address `100::`, Proxy status **Proxied (orange cloud)**. Cloudflare's documented placeholder for a hostname that only redirects; traffic never reaches Railway.
   2. **Rules → Redirect Rules → Create rule**:
      - Name: `www to apex`
      - If: **Hostname** equals `www.proxifyme.app`
      - Then: **Dynamic** redirect to `https://proxifyme.app${uri}` (or the UI's equivalent "preserve path and query")
      - Status code: **301**
      - Save and deploy

   Check with `curl.exe -I https://www.proxifyme.app` — you should see `301` and `Location: https://proxifyme.app/`.

Check from your PC:

```powershell
curl.exe https://api.proxifyme.app/health
# {"ok":true}
```

Then open `https://proxifyme.app` in a browser: you should see the download page with your live pricing. `https://www.proxifyme.app` should jump to the same page.

If a domain stays on "Waiting for DNS": check the record is grey-cloud, the name is right (`api`, not `api.proxifyme.app.proxifyme.app`), and that you deleted Namecheap's old parking records (part 1.2).

**If you upgrade Railway later**, you can add `www.proxifyme.app` as a third custom domain and point a grey CNAME at Railway instead of using the Cloudflare redirect. Until then, keep the redirect: visitors who type `www` still land on your site.

### 3.7 Smoke test with a desktop build

Build the app against your server (part 7) and sign up. With `MAIL_PROVIDER=console`, the verification code appears in Railway's **Deploy Logs** instead of your inbox. While `BILLING_MODE=dev`, checkout is simulated. Confirm that you can verify your email, buy a plan or a pay-as-you-go pack, a proxy sub-user is created at the provider, and **Copy proxy string** shows `gate.proxifyme.app`. Then set up real email (part 3.10) and Stripe (part 4).

### 3.8 Updating the server later

Push to the `main` branch on GitHub. Railway rebuilds and redeploys automatically, waits for `/health` to answer, then switches traffic. Watch it under the service's **Deployments** tab. The database schema is created and updated automatically at startup. If a deploy goes wrong, open an earlier deployment and click **Redeploy** to roll back.

### 3.9 Logs and the command line

- **Logs:** service → **Deployments** → click a deployment → **Deploy Logs**. Sign-up codes (in console mode), Stripe webhook errors, and startup messages all appear here.
- **Railway CLI** (optional): `npm i -g @railway/cli`, `railway login`, `railway link`, then `railway logs` to stream logs or `railway ssh` to open a shell inside the running container.

### 3.10 Email for verification codes and password resets

New customers must verify their email with a 6-digit code before they can buy a plan or use proxies. Customers who forget their password get a reset code by email. The server sends these through **Resend** or **Postmark**, both simple HTTPS APIs. The server refuses to start with `BILLING_MODE=stripe` unless one is configured, because without email nobody could verify and buy.

| Provider | Free tier | Paid | Notes |
| --- | --- | --- | --- |
| [Resend](https://resend.com) | ~3,000 emails/month | from ~$20/month | Quickest setup |
| [Postmark](https://postmarkapp.com) | 100 emails/month | from ~$15/month | Best reputation for transactional email. Its review process asks what you send. Answer "account verification and password reset codes only." |

Check current pricing on each site. Each customer needs one or two emails at sign-up, plus one per password reset.

**Set up Resend:**

1. Sign up at [resend.com](https://resend.com) → **Domains → Add Domain** → enter `proxifyme.app`. If it offers a sending subdomain such as `send.proxifyme.app`, accept it, so email reputation stays separate from your main domain.
2. Resend shows 3–4 DNS records (an MX and a TXT for bounces and SPF, plus a `resend._domainkey` TXT for DKIM). Add each one **exactly** in Cloudflare DNS as **DNS only**. The **Auto configure** button can add them to Cloudflare for you.
3. Add a DMARC record if you don't have one: TXT `_dmarc` = `v=DMARC1; p=none; rua=mailto:you@proxifyme.app`.
4. Click **Verify DNS Records** and wait until the domain shows **Verified**, usually within minutes.
5. **API Keys → Create API Key** → permission **Sending access**, restricted to your domain. Copy the `re_…` key.
6. In Railway's variables:

   ```ini
   MAIL_PROVIDER=resend
   MAIL_API_KEY=re_xxxxxxxxxxxxxxxx
   MAIL_FROM=Proxify <no-reply@proxifyme.app>
   ```

   The address in `MAIL_FROM` must be on the domain you verified.

**Postmark instead:** create a **Server**, go to **Sender Signatures → Add Domain**, add the DKIM and Return-Path DNS records it shows, then copy the **Server API token** from the server's **API Tokens** tab. Set `MAIL_PROVIDER=postmark` and `MAIL_API_KEY=<server token>`.

7. After Railway redeploys, sign up with a real address in the app and confirm the code arrives in the **inbox**, not spam. Check Gmail and Outlook if you can. If it lands in spam, the DNS records are usually not verified yet.

**What the codes protect against:**
- Codes are 6 digits and stored only as keyed hashes. Verification codes expire after 60 minutes, reset codes after 15.
- Each code allows 5 tries. Each account gets one new code per minute and at most 5 per day, which caps guessing at about 25 tries per account per day against a million possible codes.
- "Forgot password" answers the same whether or not an email has an account, so it can't be used to find out who your customers are.
- Resetting a password signs the customer out on every other device.
- Accounts that existed before email verification was added were marked as verified automatically.

### 3.11 "Continue with Google / GitHub" (optional)

Customers can always sign up with email and password. Google and GitHub buttons appear next to that once their credentials are set on the server. Most customers will use Google; GitHub suits developers.

Each provider needs its **callback URL** registered exactly:

```
https://api.proxifyme.app/v1/oauth/google/callback
https://api.proxifyme.app/v1/oauth/github/callback
```

**How it works:** the app opens the customer's normal browser at your API, the API redirects to the provider, and after they approve, the browser is sent back to the app on `127.0.0.1`. The app finishes sign-in with a secret that never appears in the browser, so a leaked or phished sign-in link is useless. Provider secrets live only on your server, never in the desktop app.

**Google** (free)
1. [Google Cloud Console](https://console.cloud.google.com) → create a project named `Proxify`.
2. **APIs & Services → OAuth consent screen** (now called **Google Auth Platform → Branding**): app name `Proxify`, support email, logo, home page `https://proxifyme.app`, privacy policy `https://proxifyme.app/privacy` and terms `https://proxifyme.app/terms`, authorized domain `proxifyme.app`.
3. **Audience** → **External**, then **Publish app**. With only the basic `email` and `profile` scopes no security review is needed, but Google may verify your branding before your logo shows on the consent screen.
4. **Clients → Create client → Web application**. Under **Authorized redirect URIs**, add the Google callback URL.
5. Copy the client ID and secret into `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`.

**GitHub** (free)
1. GitHub → **Settings → Developer settings → OAuth Apps → New OAuth App**: name `Proxify`, homepage `https://proxifyme.app`, callback URL the GitHub callback URL. Create it under a GitHub organization if you have one, so it isn't tied to your personal account.
2. **Generate a new client secret**. Copy the client ID and secret into `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET`.

**How accounts are matched:**
- Signing in with a provider again always reaches the same account, even if the customer later changes their email.
- If the provider confirms the customer owns an email that already has a Proxify account, the two are linked, and both the password and the provider work from then on.
- If that existing account had **never verified** its email, whoever created it never proved they own the address. Its password is removed and its sessions are ended, so nobody can register a customer's email in advance and wait for them to sign in. The rightful owner can set a password any time with **Forgot password?**.
- Accounts created through a provider have no password until the customer sets one with **Forgot password?**.
- If GitHub doesn't confirm the email is verified, it never signs into an existing account, and a new account verifies the email with a code like a password sign-up.
- New accounts accept the Terms through the notice under the buttons ("By continuing with Google or GitHub, you agree to the Terms of Service and Privacy Policy"), and the time is recorded the same way as the sign-up checkbox.

After Railway redeploys, the startup log no longer lists the provider as simulated, and its button appears in the app. In test mode (`BILLING_MODE=dev`), providers without credentials show a simulated sign-in page so you can try the flow locally. In production, providers without credentials are hidden.

---

## 4. Stripe (real payments)

The server creates prices on the fly from the plan catalog, so you **don't** need to create products in Stripe. Monthly plans are Stripe subscriptions; pay-as-you-go packs and add-ons are one-time payments.

1. **Activate the account.** At [dashboard.stripe.com](https://dashboard.stripe.com) → **Activate payments**, enter the business details, bank account, and a **statement descriptor** such as `PROXIFY`. Describe the product accurately: "Subscription and prepaid software providing residential proxy access for web data, QA, and privacy." Stripe may ask follow-up questions about proxy businesses. Answer them with your acceptable use policy (`https://proxifyme.app/acceptable-use`).
2. **Get the live secret key.** Switch off **Test mode** → **Developers → API keys** → reveal the **Secret key** (`sk_live_…`). Put it in `STRIPE_SECRET_KEY`.
   - Better: create a **restricted key** with write access to Checkout Sessions, Customers, Customer portal, and Subscriptions, and read access to Invoices and Prices.
3. **Create the webhook.** **Developers → Webhooks → Add endpoint**:
   - Endpoint URL: `https://api.proxifyme.app/v1/stripe/webhook`
   - Events:
     - `checkout.session.completed`
     - `invoice.paid`
     - `customer.subscription.updated`
     - `customer.subscription.deleted`
   - After saving, reveal the **Signing secret** (`whsec_…`) and put it in `STRIPE_WEBHOOK_SECRET`.
4. **Configure the customer portal.** **Settings → Billing → Customer portal**:
   - Turn on: update payment methods, view invoice history, and cancel subscriptions (at end of period).
   - Turn off: switching plans. Plan changes happen inside the app.
   - Add your Terms and Privacy links (`https://proxifyme.app/terms`, `https://proxifyme.app/privacy`).
5. **Taxes (recommended).** **Settings → Tax**: register where you're required to collect (for example US states where you pass thresholds, and EU VAT OSS). Tell me when you're ready and I can turn on `automatic_tax` in checkout.
6. **Radar.** In **Radar → Rules**, block payments when the CVC or postal code check fails. Proxy services attract card testing.
7. **Switch the server to live billing.** In Railway, set `BILLING_MODE=stripe` along with the two Stripe variables. After the redeploy, the Deploy Logs should say `billing: stripe`.
8. **Test with a real card.** Buy the cheapest plan and the 1 GB pay-as-you-go pack with your own card, confirm both show in the app, then refund yourself in the dashboard. **Developers → Webhooks → your endpoint** should show 2xx responses.

---

## 5. Where user data lives

### 5.1 On your server

Everything is in one SQLite database on the Railway volume: `/data/proxify.db`, plus the `-wal` and `-shm` files next to it while the server runs.

| Table | What it holds | How it is protected |
| --- | --- | --- |
| `users` | Email, whether it's verified, display name, **password hash**, plan and status, renewal date, Stripe customer and subscription IDs, the customer's proxy sub-user ID, username, and **password**, their traffic limit, their pay-as-you-go balance, when they accepted which Terms version, and whether (and why) they're banned | Passwords are hashed with **scrypt** (salted, one-way). Nobody, including you, can read them. The proxy password is encrypted with **AES-256-GCM** using `DATA_KEY`. |
| `sessions` | Sign-in sessions: user, created time, expiry (90 days) | Only a **SHA-256 hash** of each token is stored, so a stolen database can't be used to sign in |
| `profiles` | Each user's saved proxies (name, country/region/city/ISP, rotation settings, session IDs), synced across their devices | Plain JSON. Contains no secrets. |
| `checkouts` | Pending and completed checkout attempts | No card data |
| `processed_events` | IDs of Stripe webhooks already handled, so none is processed twice | — |
| `user_identities` | Which Google or GitHub account is linked to which Proxify account (the provider's user ID and the email it reported) | No provider passwords or tokens are stored. Proxify only keeps the provider's user ID. |
| `oauth_flows` | Sign-ins in progress (deleted after use, or after 15 minutes) | The one-time code is stored only as a hash and can only be redeemed by the app instance that started the sign-in |
| `email_codes` | The current verification or password reset code for each account, its expiry, and how many guesses and resends have been used | Codes are stored as an **HMAC** keyed with `DATA_KEY`, never in plain text. Used codes are deleted. |
| `admin_log` | Every action taken on the admin page: credit changes, bans, unbans, manual verifications, with time and note | — |
| `meta` | When the last off-site backup ran and whether it worked | — |

**Card numbers never touch your server.** They stay at Stripe. Proxy traffic and browsing history are never recorded. The server doesn't see traffic at all. Usage statistics are fetched live from the provider when a customer opens the dashboard.

### 5.2 On each customer's computer

| What | Where |
| --- | --- |
| Sign-in token and app settings | `config.json` in the app data folder: `%APPDATA%\Proxify` (Windows), `~/Library/Application Support/Proxify` (macOS), `~/.config/Proxify` (Linux). The token is encrypted with the OS keychain: DPAPI on Windows, Keychain on macOS, libsecret on Linux. |
| Isolated browser windows | `app-profiles/` in the same folder: one browser profile per proxied window, holding that window's cookies and logins |

### 5.3 Protecting the encryption key

`DATA_KEY` decrypts every customer's proxy password. **If you lose it, those passwords can't be recovered.** Customers' proxies would stop working until you reset their sub-user passwords at the provider. If it **leaks** together with a copy of the database, those proxy credentials are exposed.

- Store it in your password manager (1Password or Bitwarden), separate from the database backups.
- Never commit it. `.gitignore` already excludes `.env` files and `server/data/`, and `.dockerignore` keeps them out of the image.
- Anyone with access to your Railway project can see it, so turn on two-factor authentication for your Railway and GitHub accounts.

### 5.4 Backups

Use both layers: Railway's volume backups for quick rollbacks, and the server's own off-site backups in case something happens to Railway itself.

**Railway volume backups:** click the volume → **Backups** → set a schedule (daily, and weekly for longer retention). Restoring is **Backups → pick one → Restore**, which replaces the volume's contents and redeploys. Check which backup options your Railway plan includes.

**Off-site backups (built in).** Once the `BACKUP_S3_*` variables are set, the server takes a consistent snapshot of the database every 24 hours without pausing, compresses it, **encrypts it with a key derived from `DATA_KEY`**, and uploads it to your bucket as `proxify/proxify-<date>T<time>Z.db.gz.enc`. The first one runs 5 minutes after start. Redeploys don't skip or repeat backups, because the schedule counts from the last successful one, and a failed upload is retried an hour later. The admin page (part 5.6) shows the last backup and has a **Back up now** button.

*Cloudflare R2 (recommended, since your DNS is already there; 10 GB free):*
1. Cloudflare dashboard → **R2 Object Storage → Create bucket** → name `proxify-backups`, location Automatic. Leave public access **off**.
2. **R2 → Manage API tokens → Create API token** (Account API token): permission **Object Read & Write**, applied to **only** `proxify-backups`, TTL forever. Copy the **Access Key ID**, **Secret Access Key**, and the **S3 endpoint** `https://<ACCOUNT_ID>.r2.cloudflarestorage.com`. The secret is shown once.
3. Bucket → **Settings → Object lifecycle rules → Add rule**: prefix `proxify/`, delete objects 30 days after upload. That keeps a month of nightly backups and costs nothing at this size.
4. In Railway → Variables:
   ```ini
   BACKUP_S3_ENDPOINT=https://<ACCOUNT_ID>.r2.cloudflarestorage.com
   BACKUP_S3_BUCKET=proxify-backups
   BACKUP_S3_ACCESS_KEY_ID=<access key id>
   BACKUP_S3_SECRET_ACCESS_KEY=<secret access key>
   ```

*Backblaze B2 (alternative; 10 GB free):*
1. **Buckets → Create a Bucket** → `proxify-backups`, **Private**. Note the **Endpoint** shown on the bucket, for example `s3.us-west-004.backblazeb2.com`.
2. **Lifecycle Settings → Use custom lifecycle rules**: prefix `proxify/`, hide after 30 days, delete 1 day after hiding.
3. **Application Keys → Add a New Application Key**: access to `proxify-backups` only, **Read and Write**. Copy the `keyID` and `applicationKey`.
4. Variables: `BACKUP_S3_ENDPOINT=https://s3.us-west-004.backblazeb2.com`, `BACKUP_S3_REGION=us-west-004` (the region in your endpoint), plus the bucket and the two keys as above.

After Railway redeploys, the Deploy Logs say `Off-site backups every 24h to proxify-backups/proxify/`, and about 5 minutes later `Backup uploaded: …`. Open the bucket to see the file. Optional: `BACKUP_INTERVAL_HOURS` (default 24) and `BACKUP_S3_PREFIX` (default `proxify/`).

**Restoring an off-site backup** (needs the same `DATA_KEY` that was in use when the backup was taken):
1. Find the file name in the bucket, for example `proxify/proxify-20261211T031700Z.db.gz.enc`.
2. Open a shell in the container (`railway ssh`), which already has `DATA_KEY` and the bucket credentials, and stage the backup:
   ```bash
   node --experimental-transform-types --no-warnings server/src/restore-backup.ts proxify/proxify-20261211T031700Z.db.gz.enc /data/proxify.restore.db
   ```
3. Restart the service (Railway → the service → **⋮ → Restart**). On start, the server switches to the restored database and keeps the previous one as `/data/proxify.db.before-restore-<time>`, so you can switch back the same way.

To inspect a backup on your PC instead, download it from the bucket and run `$env:DATA_KEY='<key>'; npm run backup:open -- proxify-20261211T031700Z.db.gz.enc proxify-copy.db`, then open the file with any SQLite viewer (for example DB Browser for SQLite).

**Manual copy:** to take a consistent snapshot any time without a bucket, open `railway ssh` and run:

```bash
node -e "new (require('node:sqlite').DatabaseSync)('/data/proxify.db').exec(\"VACUUM INTO '/data/proxify-$(date +%Y%m%d).db'\")"
```

Restoring any backup requires the same `DATA_KEY` that was in use when it was taken.

### 5.5 Monitoring

- **Uptime:** add a free monitor at [UptimeRobot](https://uptimerobot.com) or [Better Stack](https://betterstack.com) for `https://api.proxifyme.app/health`, with email or SMS alerts. Railway also emails you when a deploy fails or the service crashes.
- **Provider traffic balance:** every customer's traffic comes out of your team balance at the provider. The top of the admin page (part 5.6) shows **Traffic allocated** to customers next to the **Provider balance**, and turns the balance red when it's lower. Keep the balance comfortably above what's allocated, and turn on auto top-up in the provider dashboard. If the balance runs out, every customer goes offline at once. Pay-as-you-go balances count toward the allocation too, and they never expire, so keep enough provider traffic to cover them. For scripts, the same numbers are at `GET /v1/admin/overview` with `Authorization: Bearer <ADMIN_TOKEN>`.
- **Backups:** the admin page shows when the last off-site backup ran, and the failure message if it's failing.

### 5.6 The admin page

Open **`https://api.proxifyme.app/admin`** and enter your `ADMIN_TOKEN`. The token stays in that browser tab only; closing the tab signs you out. Ten wrong tokens from one address lock it out for 10 minutes.

- **Search** by part of an email, an account ID, a Stripe customer ID (`cus_…`), or a proxy username. The list shows plan, pay-as-you-go balance, and flags for unverified or banned accounts.
- **Customer details:** plan and renewal date, live traffic used and left, sign-in methods, number of saved proxies, which Terms version they accepted and when, and a link to the customer in Stripe.
- **Adjust credit:** adds pay-as-you-go GB that never expire, for example as a refund for an outage. A negative number takes credit back; only unspent credit can be removed. Add a note, which goes in the log.
- **Ban:** needs a reason. The customer is signed out everywhere and can't sign in again, and their proxy password at the provider is changed, so proxy strings they copied into other tools stop working immediately. Their plan and credit are kept. **The ban doesn't cancel their Stripe subscription**, so do that in Stripe (the link is on the page) and refund if appropriate. **Lift ban** restores access; the app picks up the new proxy password automatically.
- **Mark email verified** (for customers whose codes don't arrive) and **Sign out everywhere** (for a customer who thinks their account was used by someone else).
- **Admin log:** every action on the customer, with time and note.

Treat `ADMIN_TOKEN` like a password: anyone who has it can do all of the above. To change it, set a new value in Railway; the old one stops working after the redeploy.

---

## 6. Go-live checklist

### Domain and DNS
- [ ] Domain auto-renew on at Namecheap, WHOIS privacy on, DNSSEC off at Namecheap (or set up properly through Cloudflare)
- [ ] Namecheap's parking and email-forwarding records deleted in Cloudflare
- [ ] `@` and `api` CNAMEs to Railway (DNS only), `gate` CNAME to the provider gateway (DNS only), and `www` redirected to the apex via Cloudflare (part 3.6)
- [ ] `https://api.proxifyme.app/health` returns `{"ok":true}`, `https://proxifyme.app` shows the download page, and `https://www.proxifyme.app` redirects to it
- [ ] `nslookup gate.proxifyme.app` resolves, and a copied proxy string works with `curl`

### Railway
- [ ] Volume attached at `/data`, and the Deploy Logs say `Data folder: /data`
- [ ] Volume backups scheduled
- [ ] Off-site backups to R2 or B2 configured, a `Backup uploaded` line in the logs, and a 30-day lifecycle rule on the bucket (part 5.4)
- [ ] Two-factor authentication on for Railway and GitHub; the GitHub repository is private

### Server configuration
- [ ] `PORT=8787`, `PUBLIC_URL=https://api.proxifyme.app`
- [ ] `GATEWAY_HOST=gate.proxifyme.app`
- [ ] `DATA_KEY` generated, in Railway **and** in your password manager
- [ ] `ADMIN_TOKEN` set to a long random value, saved in your password manager, and `https://api.proxifyme.app/admin` signs in with it
- [ ] `DOWNLOADS_URL` set once the installers are uploaded, and every download button works

### Email
- [ ] Sending domain verified at Resend or Postmark (SPF, DKIM), and a DMARC record added
- [ ] `MAIL_PROVIDER`, `MAIL_API_KEY`, `MAIL_FROM` set
- [ ] A real sign-up receives its code in the inbox (not spam), and "Forgot password?" works end to end
- [ ] `support@proxifyme.app` reaches you (Cloudflare Email Routing)

### Sign-in providers (optional)
- [ ] Google and/or GitHub registered with its callback URL, credentials set, and its button tested with a real account
- [ ] Google consent screen published with your name, logo, and privacy/terms links

### Provider
- [ ] Team/reseller account funded, with enough traffic for all plans and pay-as-you-go packs sold, plus a buffer
- [ ] Auto top-up or a low-balance alert enabled
- [ ] API key in `PROVIDER_API_KEY`

### Payments
- [ ] Stripe account activated, statement descriptor set
- [ ] Live secret key and webhook secret set, `BILLING_MODE=stripe`
- [ ] Webhook endpoint subscribed to the 4 events, deliveries succeeding
- [ ] Customer portal configured
- [ ] Tax registration decided
- [ ] Real plan purchase and pay-as-you-go purchase tested end to end, then refunded

### Data safety
- [ ] One off-site backup restored once, to prove it works (part 5.4)
- [ ] Uptime monitor on `/health`

### Legal pages
`website/terms.html`, `website/privacy.html`, and `website/acceptable-use.html` are **outlines with placeholders**. Replace them with your own text before taking money.
- [ ] **Terms of Service**: subscriptions, pay-as-you-go credit, refunds, account termination
- [ ] **Acceptable Use Policy**: no fraud, spam, credential stuffing, attacks, or illegal content. The provider requires this of resellers, and Stripe will ask for it.
- [ ] **Privacy Policy**: what you store (part 5.1), Stripe as payment processor, the provider, Railway and your backup bucket (R2 or B2) as subprocessors, data deletion requests
- [ ] A support email address that someone reads

**How Terms acceptance works:** email sign-ups must tick "I agree to the Terms of Service and Privacy Policy" (both are links to `/terms` and `/privacy`). Google and GitHub sign-ups see the same links in a notice under the buttons. The server stores when each customer accepted and which version. The version starts as `2026-12-11`. **When you change the Terms later**, set `TERMS_VERSION` in Railway to the new date, for example `TERMS_VERSION=2027-03-01`. The next time each customer opens the app, they're asked to accept the new Terms, and their proxies pause until they do. The admin page shows each customer's accepted version and date.

### Built-in tools
- [x] **Terms acceptance** recorded with a timestamp and version (above)
- [x] **Auto-update** in the desktop app (part 10)
- [x] **Admin page** to look up customers, adjust traffic, and ban abuse (part 5.6)
- [x] **Automatic off-site database backups** to R2 or B2 (part 5.4)

---

## 7. Building the installers

### 7.1 Point the app at your server

The production API address is baked into the build from the `MAIN_VITE_API_URL` variable. Without it, builds use `https://api.proxifyme.app`.

The simplest way is a `.env` file in the project root. It's ignored by git, and the build reads it automatically:

```ini
MAIN_VITE_API_URL=https://api.proxifyme.app
```

### 7.2 Set your company name and contact

These appear in installers, the Windows "Programs and Features" list, Linux package managers, and the macOS About box:

- `package.json` → `author.name` (shown as the developer), `author.email`, `homepage`
- `electron-builder.yml` → `copyright`, `linux.maintainer`
- `productName` and `appId` are already `Proxify` and `app.proxify.desktop`. Change them only if you rebrand. **Don't change `appId` after release**, because macOS and Windows use it to recognize upgrades.
- `website/*.html` → the support and abuse email addresses in the footer and legal pages

On signed builds, the developer name that users see in security prompts comes from your **signing certificate** (part 8), so make sure it matches your legal or business name.

### 7.3 Build on your Windows PC

```powershell
cd C:\Users\thedu\Documents\proxy-manager
npm install
npm run dist:win
```

Output in `dist\`:

| File | What it is |
| --- | --- |
| `Proxify-Setup-x64.exe` | Installer for normal Windows PCs |
| `Proxify-Setup-arm64.exe` | Installer for ARM Windows laptops (Snapdragon) |
| `Proxify-Portable-x64.exe` | Runs without installing, handy for testing |

**Linux builds from Windows** work through WSL. Install it with `wsl --install` → Ubuntu, then inside Ubuntu install Node 24, copy or clone the project into the Linux filesystem, and run `npm ci && npm run dist:linux`. Output: `Proxify-linux-x86_64.AppImage` and `Proxify-linux-amd64.deb`.

**macOS builds require a Mac.** You can borrow or rent one (MacStadium, or AWS EC2 Mac), or use the free GitHub Actions workflow below.

### 7.4 Build all three platforms in the cloud (recommended)

`.github/workflows/release.yml` builds Windows, macOS, and Linux on GitHub's free runners:

1. In the GitHub repository: **Settings → Secrets and variables → Actions → Variables** → add `API_URL` = `https://api.proxifyme.app`.
2. **Test build:** **Actions → release → Run workflow**. When it finishes, download the `proxify-Windows`, `proxify-macOS`, and `proxify-Linux` artifacts from the run page.
3. **Real release:** tag and push, and it publishes a GitHub Release with every installer plus `SHA256SUMS.txt`:

   ```powershell
   git tag v1.0.0
   git push origin v1.0.0
   ```

Until you add signing secrets (part 8), builds are unsigned. They work, but show warnings.

### 7.5 What testers see with unsigned builds

| OS | Warning | How to get past it for testing |
| --- | --- | --- |
| Windows | "Windows protected your PC" (SmartScreen) | **More info → Run anyway** |
| macOS | "Apple could not verify Proxify is free of malware" (or "Proxify is damaged" for builds made before the ad-hoc signing fix) | Drag Proxify to Applications, open it once and click **Done**, then **System Settings → Privacy & Security → Open Anyway** → enter your password. Or run `xattr -cr /Applications/Proxify.app` in Terminal, then open it normally. Right-click → Open no longer works on macOS 15 and later. |
| Linux | None for `.deb`. AppImage must be made executable. | `chmod +x Proxify-*.AppImage` |

That's fine for you and testers. Paying customers should get signed builds.

### 7.6 Test pass on each OS

- [ ] Install, launch, sign up against your live API, and verify the email with the code you receive
- [ ] Sign out, use **Forgot password?**, and sign back in with the new password
- [ ] Buy the cheapest plan and a pay-as-you-go pack (live, then refund), and both show in the app
- [ ] Create a proxy, launch a browser window through it, and check the IP at `ipinfo.io`
- [ ] Click **New IP** while the window is open: the window's next page load shows the new IP without restarting it
- [ ] Open **Sessions**, add a few, run **Check all on whoer.to**, and make a clean one active
- [ ] Two windows with different proxies show different IPs
- [ ] **Copy proxy string** shows `gate.proxifyme.app`
- [ ] Quit, relaunch, still signed in. Uninstall cleanly.

---

## 8. Code signing

Signing proves the installer came from you and hasn't been modified. Without it, Windows and macOS warn or block. Each platform has its own system.

### 8.1 Windows

**What you need:** a code-signing certificate in your **legal name or registered business name**. That name is what Windows shows as the "Verified publisher." Since 2023, certificate keys must live in hardware or a cloud HSM, so you no longer get a downloadable `.pfx` file.

| Option | Cost | Notes |
| --- | --- | --- |
| **Microsoft Azure Trusted Signing** | ~$10/month | Cheapest and simplest. Microsoft verifies your identity. Availability is limited to certain countries and business ages, so check current eligibility on the signup page. Integrates directly with electron-builder. |
| OV certificate with cloud signing (SSL.com eSigner, DigiCert KeyLocker, Sectigo) | ~$130–400/year | Works for individuals and new businesses. Signs through the vendor's cloud. |
| EV certificate | ~$300–600/year | No longer skips SmartScreen reputation (Microsoft changed this in 2024), so usually not worth the premium |

> **SmartScreen reputation:** even signed apps from a new publisher can show the blue "Windows protected your PC" screen for the first few hundred downloads, until Microsoft's reputation system learns the publisher. That's normal and fades with time. Always signing with the same certificate speeds it up.

**Set up Azure Trusted Signing:**

1. Create an Azure account → search **Trusted Signing** → create a **Trusted Signing Account** (Basic SKU) in a region near you, for example East US.
2. In the account → **Identity validation** → **New identity** → **Public** → enter your legal or business details. Microsoft verifies them, which takes from hours to a few days.
3. **Certificate profiles → Create** → type **Public Trust**, linked to the validated identity. Name it, for example, `proxify-public`.
4. **Microsoft Entra ID → App registrations → New registration** → name it `proxify-signing` → create a **client secret**. Note the tenant ID, client ID, and secret.
5. Back in the Trusted Signing account → **Access control (IAM)** → add role **Trusted Signing Certificate Profile Signer** to `proxify-signing`.
6. Add to `electron-builder.yml` under `win:`:

   ```yaml
   win:
     # ...existing settings...
     azureSignOptions:
       publisherName: Your Legal Name or Company LLC   # must match the validated identity exactly
       endpoint: https://eus.codesigning.azure.net     # your account's region endpoint
       codeSigningAccountName: your-trusted-signing-account
       certificateProfileName: proxify-public
   ```

7. Add GitHub secrets `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, and `AZURE_CLIENT_SECRET`. The workflow already passes them through. For local signing, set the same three as environment variables before running `npm run dist:win`.

**Verify:** right-click the installer → **Properties → Digital Signatures**. Your name should be listed, and the signature should read "This digital signature is OK."

### 8.2 macOS (signing and notarization)

**What you need:** an **Apple Developer Program** membership ($99/year) at [developer.apple.com/programs](https://developer.apple.com/programs/).

- Enroll as an **Organization** (requires a free D-U-N-S number for your company) to show the company name, or as an **Individual** to show your personal name. This name is what Mac users see as the developer.

**Step 1: Developer ID certificate** (on a Mac, once):

1. **Xcode → Settings → Accounts** → add your Apple ID → **Manage Certificates → + → Developer ID Application**.
   (Or on developer.apple.com → **Certificates → + → Developer ID Application**, using a certificate signing request from Keychain Access.)
2. In **Keychain Access → My Certificates**, right-click **Developer ID Application: Your Name (TEAMID)** → **Export** → `.p12` with a strong password.
3. Base64-encode it for GitHub: `base64 -i DeveloperID.p12 | pbcopy`

**Step 2: Notarization API key:**

1. [App Store Connect](https://appstoreconnect.apple.com) → **Users and Access → Integrations → App Store Connect API → Team Keys → +** → role **Developer**.
2. Download the `.p8` file (only possible once). Note the **Key ID** and **Issuer ID**.

**Step 3: GitHub secrets:**

| Secret | Value |
| --- | --- |
| `MAC_CERT_P12_BASE64` | The base64 text of the `.p12` |
| `MAC_CERT_PASSWORD` | The `.p12` export password |
| `APPLE_API_KEY_P8` | The full contents of the `.p8` file, including the BEGIN/END lines |
| `APPLE_API_KEY_ID` | Key ID |
| `APPLE_API_ISSUER` | Issuer ID |

The workflow signs with hardened runtime and submits to Apple for notarization automatically. Notarization takes 1–15 minutes. Apple scans the app and "staples" an approval ticket so it opens without warnings, even offline.

To sign locally on a Mac, export `CSC_LINK=/path/DeveloperID.p12`, `CSC_KEY_PASSWORD`, `APPLE_API_KEY=/path/AuthKey_XXXX.p8`, `APPLE_API_KEY_ID`, and `APPLE_API_ISSUER`, then run `npm run dist:mac`.

**Verify on a Mac:**

```bash
spctl -a -vvv -t install Proxify-mac-arm64.dmg
# accepted, source=Notarized Developer ID, origin=Developer ID Application: Your Name (TEAMID)
```

### 8.3 Linux

Linux has no central OS signing authority, and AppImage and `.deb` downloads install without warnings. To build trust:

- Publish **`SHA256SUMS.txt`**. The release workflow generates it. Users can check a file with `sha256sum -c SHA256SUMS.txt --ignore-missing`.
- Optionally **sign the checksum file with GPG**: `gpg --armor --detach-sign SHA256SUMS.txt`, and publish your public key on your website.
- Later, an **APT repository** (signed with that GPG key) lets Ubuntu and Debian users install and update with `apt`.

---

## 9. The download website

### 9.1 The page itself

The website is in `website/` and is served by the same Railway service at `https://proxifyme.app` (any path the API doesn't use). There's nothing separate to host.

| File | What it is |
| --- | --- |
| `index.html`, `site.js`, `styles.css`, `logo.svg` | The landing page: features, live pricing loaded from `/v1/plans` (plans and pay-as-you-go packs), and download buttons. It detects the visitor's OS and highlights the right installer. |
| `terms.html`, `privacy.html`, `acceptable-use.html` | Legal page **outlines**, at `/terms`, `/privacy`, `/acceptable-use`. Replace the placeholder text before launch. |
| `404.html` | Shown for unknown paths |

Edit these files and push to GitHub; Railway redeploys in about a minute. In HTML files, `%DOWNLOADS_URL%` is replaced with the `DOWNLOADS_URL` variable, so the same files work on any domain.

### 9.2 Host the installer files

The download buttons link to `DOWNLOADS_URL` + the fixed file names from `electron-builder.yml` (for example `Proxify-Setup-x64.exe`). Point `DOWNLOADS_URL` at one of these:

**Option A: GitHub Releases (simplest).** The release workflow uploads every file to a GitHub Release. Release files of a **private** repository can't be downloaded by the public, so create a separate **public** repository just for releases (for example `marcuscodewriter/proxify-releases`), and publish releases there. Then:

```ini
DOWNLOADS_URL=https://github.com/marcuscodewriter/proxify-releases/releases/latest/download/
```

This always points at the newest release, because the file names never change.

**Option B: Cloudflare R2 with your own domain (most professional).**
1. **Cloudflare → R2 → Create bucket** `proxify-downloads` → **Settings → Custom Domains** → connect `downloads.proxifyme.app`. Cloudflare creates the DNS record for you.
2. Upload each release's files into a `latest/` folder, overwriting the previous ones, through the dashboard or `rclone copy dist/ r2:proxify-downloads/latest/ --include "*.{exe,dmg,zip,AppImage,deb,yml,blockmap}" --exclude "builder-*"`. **Include the `latest*.yml` and `.blockmap` files and the macOS `.zip` files**, because installed apps update from them (part 10). Optionally keep a copy under `v1.0.0/`.
3. Set `DOWNLOADS_URL=https://downloads.proxifyme.app/latest/` in Railway. R2 charges nothing for downloads (egress).

> Linux file names: electron-builder writes the architecture in each format's own convention: `x86_64` for AppImage and `amd64` for `.deb`. The website already uses these. Check `dist/` after your first Linux build, and if a name differs, update the `data-file` attribute in `website/index.html`.

The macOS default is Apple Silicon, which covers every Mac sold since 2020. Intel Mac owners use the second macOS button.

---

## 10. Shipping an update

1. Bump `version` in `package.json`, for example `1.0.0` → `1.0.1`. **Installed apps only update to a higher version number.**
2. Commit, then `git tag v1.0.1 && git push origin main v1.0.1`.
3. GitHub Actions builds, signs, notarizes, and publishes the release, including the update files.
4. If you use R2, upload the new files over `latest/` (part 9.2).
5. If the server or website changed, the push to `main` already redeployed it on Railway. **Deploy the server first** when a desktop update depends on new server features.

**How customers get it:** installed copies check `https://api.proxifyme.app/v1/updates/` 15 seconds after starting and then every 6 hours. Your server redirects that to `DOWNLOADS_URL`, where the app reads `latest.yml` (Windows), `latest-mac.yml`, or `latest-linux.yml` to see whether a newer version exists. It downloads the update in the background (Windows downloads only the changed parts, using the `.blockmap` files), then shows **"Proxify 1.0.1 is ready to install. Restart now"** in the app and the tray menu. If they don't restart, the update installs the next time they quit. Before restarting, the app stops its proxies and restores the system proxy settings, just like a normal quit. Customers can turn off automatic downloads, or check manually, under **Settings → Updates**.

Because the app asks your server where to look, you can move the downloads (say, from GitHub Releases to R2) by changing `DOWNLOADS_URL` alone. Already-installed apps follow.

**What updates itself:**

| Install type | Auto-update |
| --- | --- |
| Windows installer (`Proxify-Setup-*.exe`) | Yes |
| macOS (`.dmg`) | Yes, **only when signed and notarized** (part 8.2). Unsigned Mac builds show an error under Settings → Updates; testers re-download instead. |
| Linux AppImage | Yes |
| Windows portable `.exe`, Linux `.deb` | No. Settings → Updates tells these customers to download the newest version from the website. |

On Windows, unsigned builds update fine. Once you sign (part 8.1), keep using the same certificate, since the updater checks that new versions come from the same publisher.

**Test it once before launch:** install version 1.0.0 from your downloads, publish 1.0.1, open the installed app, and within a minute **Settings → Updates** should show the download and then **Restart and update**.

---

## Appendix: hosting on your own VPS instead of Railway

A VPS (Hetzner CPX11 ~€5/month, DigitalOcean or Vultr ~$6/month) is cheaper at scale and gives you a fixed IP, at the cost of managing the machine yourself. Ready-made files are in `deploy/`.

**DNS:** the VPS overview page shows its **IPv4** (and usually **IPv6**) address. Create `A` records for `api`, `@`, and `www` pointing at the IPv4, and `AAAA` records pointing at the IPv6, all **DNS only**, instead of the Railway CNAMEs.

**Prepare an Ubuntu 24.04 server** (SSH in as root):

```bash
apt update && apt upgrade -y
apt install -y curl git sqlite3 ufw unattended-upgrades
dpkg-reconfigure -plow unattended-upgrades       # automatic security updates
ufw allow OpenSSH && ufw allow 80,443/tcp && ufw --force enable   # port 8787 stays private
curl -fsSL https://deb.nodesource.com/setup_24.x | bash - && apt install -y nodejs
useradd --system --home /opt/proxify --shell /usr/sbin/nologin proxify
mkdir -p /opt/proxify /var/lib/proxify /etc/proxify
chown proxify:proxify /var/lib/proxify && chmod 700 /var/lib/proxify
git clone <your-private-repo-url> /opt/proxify
```

**Configure:** `cp /opt/proxify/server/.env.example /etc/proxify/proxify.env && chmod 600 /etc/proxify/proxify.env`, then fill it in as in part 3.4, plus `HOST=127.0.0.1`, `TRUST_PROXY=1`, and `DATA_DIR=/var/lib/proxify`.

**Run and add HTTPS:**

```bash
cp /opt/proxify/deploy/proxify.service /etc/systemd/system/ && systemctl daemon-reload && systemctl enable --now proxify
apt install -y debian-keyring debian-archive-keyring apt-transport-https
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
apt update && apt install -y caddy
cp /opt/proxify/deploy/Caddyfile /etc/caddy/Caddyfile   # edit the hostnames, and add proxifyme.app and www for the website
systemctl reload caddy
```

**Update:** `cd /opt/proxify && git pull && systemctl restart proxify`. **Logs:** `journalctl -u proxify -f`.

**Backups:** `cp /opt/proxify/deploy/backup.sh /usr/local/bin/proxify-backup && chmod +x /usr/local/bin/proxify-backup`, then `echo '17 3 * * * root /usr/local/bin/proxify-backup' > /etc/cron.d/proxify-backup` for nightly snapshots kept 14 days in `/var/backups/proxify`. For off-site copies, set the `BACKUP_S3_*` variables as in part 5.4. To restore, stop the service, run `npm run backup:open -- <key> /var/lib/proxify/proxify.restore.db` from `/opt/proxify` with the env file loaded, and start it again.
