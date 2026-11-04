<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## Cloud Agent

The app is one Next.js server. Root and `backend/` each have a lockfile.

- Install: `npm ci`, then `npm ci --prefix backend`.
- Dev server: `npm run dev` listens on `http://127.0.0.1:3000`.
- Fixture market: `http://127.0.0.1:3000/?preview=1` (development only). Search, open a ticker, and enter an amount. Demo mode does not place an order.
- Without Supabase environment variables, `/` renders the prelaunch screen. It does not show fixture tickers.
- Frontend checks: `npm test`, `npm run typecheck`, `npm run build`. Backend check that does not need a database: `npm run typecheck --prefix backend`.
- `npm test --prefix backend` wipes its database and refuses the committed stack `xtal-local`. It needs a disposable local Supabase and `XTAL_DISPOSABLE_DB` set to that stack's project id. Do not aim those tests at a shared or remote database. This environment does not start Supabase.
