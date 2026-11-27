# ADR-009: GitHub Pages hosts the frontend in demo mode

**Status:** Accepted · **Date:** 2026-11-21

## Context
GitHub Pages serves static files only. It can't run Node, MongoDB or Redis, and it can't rewrite URLs to `index.html`.

## Decision
- The frontend depends on a tiny transport interface. The build picks the **HTTP client** when `VITE_API_URL` is set, otherwise the **in-browser mock API** (localStorage) that mirrors the server's routes, error codes and rules, reusing the backend's pure domain modules.
- **HashRouter** so deep links (`#/orders/123`) work without server rewrites.
- `vite base` is set to `/<repo>/` by the deploy workflow.
- To connect Pages to a real backend: deploy the API (e.g. Render + Atlas + Upstash), set repository variable `API_URL`, and on the API set `CORS_ORIGINS=https://<user>.github.io` and `COOKIE_SAMESITE=none` (cross-site cookie, so `Secure` is required).

## Alternatives
Vercel/Netlify for the frontend + Render for the API (fewer constraints; Pages was the requirement); `404.html` redirect hack for BrowserRouter (works, but it's hacky and returns real 404 status codes).

## Consequences
+ A free, always-on, clickable demo.
− Demo data is per browser; it isn't the real system. The banner says so.
− Cross-site cookies are increasingly restricted by browsers; for production, serve the SPA and API from the same site (e.g. `app.example.com` + `api.example.com`).
