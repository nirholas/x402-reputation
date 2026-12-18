# AGENTS.md

Operating notes for AI coding agents working in this repository. Everything here is read from the files in the tree; update it when the facts change.

## What this repository is

TypeScript Express service with two x402-paywalled routes (`GET /score/:merchantId`, `POST /attest`, $0.001 each) over a file-based ledger of signed fulfillment attestations. Self-contained: no external API. Attestor identity and payment transactions are not verified, so do not describe scores as proof.

- Source: https://github.com/nirholas/x402-reputation
- Site: https://nirholas.github.io/x402-reputation/ (GitHub Pages, legacy build from `/docs` on `main`)
- License: Apache-2.0 (see `LICENSE`)

## Layout

- `src/server.ts`: Express app: paywall, free routes (`/merchants`, `/attestations/:id`, `/verify`, `/health`), paid routes, static `public/`. Port 4024.
- `src/payments.ts`: Dual-rail x402 v2 paywall (per-route price or resolver), settlement receipt helpers, `onPaymentNotSettled` undo hook. Verifies before the route handler runs and settles only if it answers below 400 (a route can opt into `settleFirst`; none here does).
- `src/x402.ts`: x402 v2 protocol layer on `@x402/core` (headers, CAIP-2 networks, facilitator, Bazaar extension, live manifest). Shared across the x402 Suite; do not edit it here.
- `src/service.ts`: `createAttestation`, `scoreMerchant`, `merchantIndex`, scoring constants (half-life, per-attestor cap, outcome credit).
- `src/sign.ts`: Canonical-JSON HMAC-SHA256 `signArtifact`, `resignInPlace`, `verify`; dev-secret fallback.
- `src/store.ts`: JSON file persistence under `DATA_DIR` (default `data/`).
- `src/wallet.ts`: EVM and Solana address parsing for attestors.
- `src/schemas.ts`: per-route schemas, sent as the x402 v2 Bazaar extension.
- `public/`: Files served by the app (index.html, openapi.json, `.well-known/x402`). Not the Pages site.
- `docs/`: GitHub Pages site (index.html, tutorial.md, api.md, agents.md, sitemap.xml, llms.txt). `.nojekyll` is set, so .md files are served raw and links need the `.md` suffix.
- `examples/`: `agent-client.ts` (paid flow with `@x402/fetch` and viem), `curl.md`, `mcp-tool.md`.
- `plugins/, .claude-plugin/`: Claude Code plugin and marketplace manifest.
- `skill.md, openapi.json, llms.txt, llms-full.txt`: Agent-facing docs. `llms-full.txt` is the README up to the growth footer.

## Commands

Node ^22.20.0 || >=24.5.0. Install with `npm install` (the lockfile is `package-lock.json`).

| Task | Command |
|---|---|
| dev | `npm run dev` |
| build | `npm run build` |
| start | `npm start` |
| client | `npm run client` |

There is no test suite. `npm run build` (`tsc`) is the only static check; run it before finishing.

## Rules

- The paywall settles payment only after the handler answers below 400, so 404, 409 and 400 responses from `/score` and `/attest` are not charged. `POST /attest` removes its record again if settlement fails (`onPaymentNotSettled` → `removeAttestation`). Keep it that way when adding a route that writes state.
- `createAttestation` defaults a missing or invalid `outcome` to `fulfilled`.
- `sign.ts` falls back to a public dev secret with no startup warning.
- Keep `README.md`, `skill.md`, `openapi.json`, `public/.well-known/x402` and `docs/` in step with `src/` when prices, routes, fields or networks change.
- Do not create or edit anything under `.github/workflows/`.
- Never commit `.env`, keys or a real `SIGNING_SECRET`. Security issues go through `SECURITY.md`, never a public issue.
- No TODO comments, stubs or placeholder data. Commit messages describe the change.
