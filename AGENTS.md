# Repository Guidelines

## Project structure

This is a TypeScript npm workspace for Tractor (升级 / 拖拉机). `frontend/` contains the React/Vite browser app, `backend/` the Fastify API and persistence, `packages/rules/` pure game logic, and `packages/protocol/` shared validated schemas. Browser tests live in `tests/browser/`; rules and API tests are colocated as `*.test.ts`. Container files and SQL live in `infrastructure/`, Helm templates in `charts/tractor-game/`, supporting scripts in `scripts/`, and rule decisions and architecture notes in `docs/`.

Keep network, database, clock, and random-number access outside the pure rules package. The server validates moves and projects only the requesting player's hand and permitted public state. Changes to game rules must follow `docs/rules-decisions.md` and the supplied specification.

## Commands

Use Node.js 24 and `npm ci`, which installs the versioned Git hooks. Run `npm run dev` for local development, `npm run check` for formatting, secret scanning, lint, typecheck, hook integration tests, unit/API tests, and builds, and `npm run test:e2e` for browser tests. Install Chromium with `npx playwright install chromium`, or use `PLAYWRIGHT_CHANNEL=chrome` for local Chrome. Override `E2E_WEB_PORT` and `E2E_API_PORT` when development servers occupy default ports.

`make help` lists development, test, deployment, and operation tasks. `make check` wraps `npm run check`; `make deploy` validates the chart, publishes images through the default cluster's local-registry, and deploys with Helmfile. See `docs/kubernetes.md`; `make compose-deploy` is the local dev/test stack. It deploys the current checkout without fetching Git changes. Stop/down tasks retain data volumes. Backup tasks require an explicit `BACKUP_FILE` outside the repository; file backups do not dump PostgreSQL or guarantee a consistent snapshot during concurrent writes.

`TEST_DATABASE_URL=... npm run test:postgres` verifies PostgreSQL storage using isolated temporary schemas in a test database. PostgreSQL is optional for local play; `ROOM_SQLITE_PATH` selects SQLite rooms instead. Do not also set `DATABASE_URL`. Production uses shared PostgreSQL, while solo JSON snapshots stay on a one-replica PVC with Recreate rollouts. See `README.md` for exact setup and configuration.

For chart changes, run `make k8s-validate`; it checks public PostgreSQL/SQLite renders and storage safety guards without cluster credentials and also runs in CI. `status`, `logs`, `stop`, `restart`, and `down` operate on local Compose; production uses `k8s-*` tasks. `health` checks public production HTTPS, while `compose-health` discovers the local frontend port. `k8s-backup` exports PostgreSQL; `k8s-data-backup` archives solo PVC files. Quiesce file mutations for consistent backups. Commit source changes before publishing images; the push script rejects a dirty checkout.

## Style and testing

Use strict TypeScript, descriptive names, two-space indentation, Prettier, and ESLint. Keep modules focused and avoid unrelated refactoring. Run `npm run format` after edits; `AGENTS.md` is intentionally excluded from formatting. Commit the dependency lockfile when changing dependencies.

Favor deterministic rule and state-transition tests. Persistence changes must cover concurrent mutations, rejected commands, rollback, and recovery. Visual or interactive changes need relevant browser coverage and recorded verification. Document coverage boundaries in `docs/testing.md`.

## Commits and pull requests

Use Conventional Commits with concise imperative descriptions and focused commits, such as `feat: add room validation` or `fix(rooms): reject stale commands`. The `commit-msg` hook uses commitlint's conventional preset and a 72-character header limit; see `commitlint.config.js`. The pre-commit hook checks staged content for credentials, sensitive paths, formatting, lint, naming, types, and supported language conventions. Explain the problem and resulting behavior, list verification, and link issues when relevant. Include screenshots for visible changes and state setup changes or known limitations.

## Security and configuration

Never commit secrets, credentials, generated output, dependencies, or saved hands. Room tokens and private database events stay server-side except for the requesting player's session token. PostgreSQL and SQLite store multiplayer rooms only; solo snapshots still require a single process per save directory. Production hosting, TLS, backups, and paid provisioning require separate scope.
