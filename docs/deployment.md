# Deployment

## 1. Push to GitHub (from your project folder)

Create an **empty** repository on GitHub (no README), e.g. `inventory-order-platform`. Then, in `D:\Project\Inventory-management-system`:

**First, move the CI/CD workflows into place** (they were delivered in `deploy/github-workflows/`):

```powershell
New-Item -ItemType Directory -Force .github\workflows | Out-Null
Move-Item deploy\github-workflows\*.yml .github\workflows\
```

Then:

```bash
git init
git add .
git commit -m "Inventory & Order Management Platform"
git branch -M main
git remote add origin https://github.com/<your-username>/inventory-order-platform.git
git push -u origin main
```

> If you want a history that shows the modules being built step by step, commit module by module instead:
> `git add server/src/config server/src/lib server/src/middleware && git commit -m "feat: foundation"`, then auth, catalog, inventory, orders, jobs, reports, client, docs.

## 2. Enable GitHub Pages (frontend, demo mode)

1. Repo → **Settings → Pages → Build and deployment → Source: GitHub Actions**.
2. The **Deploy frontend to GitHub Pages** workflow runs on every push to `main` (or run it from the **Actions** tab → *Run workflow*).
3. The site appears at `https://<your-username>.github.io/<repo-name>/`.

The **CI** workflow runs the server unit + integration tests and builds the client on every push and pull request. A green check on the commit means every guarantee in the test suite holds against a real MongoDB replica set.

## 3. (Optional) Deploy the real backend

| Piece | Free-tier option |
|---|---|
| MongoDB replica set | MongoDB Atlas M0 (Atlas clusters are replica sets, so transactions work) |
| Redis | Upstash Redis (use the `rediss://` URL) |
| API + worker | Render: one **Web Service** (`node src/server.js`) + one **Background Worker** (`node src/worker.js`), root dir `server` |

API environment variables:

```
NODE_ENV=production
MONGO_URI=mongodb+srv://...           # Atlas
REDIS_URL=rediss://...                # Upstash
JWT_ACCESS_SECRET=<64 random hex chars>
CORS_ORIGINS=https://<your-username>.github.io
COOKIE_SAMESITE=none                  # SPA and API are on different sites
TRUST_PROXY=1                         # behind Render's proxy (correct client IP for rate limiting)
```

Seed once: `npm run seed` from a Render shell (or locally with the Atlas URI).

Point the Pages build at it: repo → **Settings → Secrets and variables → Actions → Variables → New variable** `API_URL = https://<your-api>.onrender.com/api/v1`, then re-run the Pages workflow.

> Note: cross-site cookies (`SameSite=None`) are blocked by some browsers' third-party-cookie protections. For a real production setup, put the SPA and API on the same site (e.g. `app.example.com` and `api.example.com`) and use `COOKIE_SAMESITE=lax`.

## 4. Production checklist

- [ ] `JWT_ACCESS_SECRET` from a secret manager, rotated periodically
- [ ] MongoDB: 3-member replica set, backups, `autoIndex` off and indexes created during deploy
- [ ] Redis with persistence (AOF), so delayed jobs survive restarts
- [ ] At least 2 API instances behind a load balancer; `/ready` as the readiness probe
- [ ] Worker scaled separately; alert on failed-job count and queue depth
- [ ] Logs shipped to a central store; alert on 5xx rate and `INVENTORY_INVARIANT_VIOLATION`
