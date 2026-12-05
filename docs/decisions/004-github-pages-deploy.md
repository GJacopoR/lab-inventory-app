# Decision: GitHub Pages Deployment Strategy

## Context

Need reliable deployment to GitHub Pages with SPA routing.

## Decision

- Set base path via `GITHUB_PAGES=true npm run build`
- Use relative manifest paths (`.`)
- 404.html saves route to `sessionStorage` and redirects to base
- Custom service worker registration detects environment

## Consequences

- Works locally without env var (`/` base path)
- Works on GitHub Pages (`/lab-inventory-app/` base path)
- Deep links refresh correctly
- **2026-06**: Fixed incorrect path assumption: repo is `lab-inventory-app`, not `inventory-app`

## Status update (2026-12-05)

Superseded for production: automatic Pages deploy is disabled (audit decision Q9). The workflow `.github/workflows/deploy.yml` is kept for history and runs only on manual dispatch. Base-path and 404 fallback logic remain in the codebase.
