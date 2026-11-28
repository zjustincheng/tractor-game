.DEFAULT_GOAL := help

NPM ?= npm
COMPOSE ?= docker compose -f docker-compose.yml
ARGS ?=
SERVICE ?=
WAIT_TIMEOUT ?= 120
HEALTH_URL ?= http://127.0.0.1:8084/api/health
BACKUP_SOURCE ?= backend/data/matches
BACKUP_FILE ?=
export BACKUP_SOURCE BACKUP_FILE HEALTH_URL

.PHONY: help install hooks dev build start check lint typecheck format format-check \
	secrets test test-watch test-hooks test-postgres test-e2e browser-install \
	roblox-test roblox-build roblox-serve compose-config docker-build up deploy \
	down stop restart status logs health db-up db-stop db-shell backup backup-check docker-backup

help: ## List tasks; pass ARGS='...' to npm commands and SERVICE=backend to logs/stop/restart
	@awk 'BEGIN { FS = ":.*## " } /^[a-zA-Z0-9_-]+:.*## / { printf "  %-18s %s\n", $$1, $$2 }' $(MAKEFILE_LIST)

install: ## Install locked npm dependencies and Git hooks (Node.js 24)
	$(NPM) ci

hooks: ## Reinstall the versioned Git hooks in this checkout
	$(NPM) run prepare

dev: ## Start the API and Vite development servers
	$(NPM) run dev

build: ## Build the frontend and backend
	$(NPM) run build

start: ## Start the built backend
	$(NPM) start

check: ## Run formatting, secrets, lint, types, hook/unit/API tests, and builds
	$(NPM) run check

lint: ## Check JavaScript/TypeScript naming, lint, and code-quality rules
	$(NPM) run lint

typecheck: ## Check strict TypeScript types
	$(NPM) run typecheck

format: ## Format supported source, configuration, and documentation
	$(NPM) run format

format-check: ## Check Prettier formatting without editing files
	$(NPM) run format:check

secrets: ## Scan tracked files for credentials and sensitive paths
	$(NPM) run check:secrets

test: ## Run unit/API tests; optionally pass ARGS='path/to/test.ts'
	$(NPM) test -- $(ARGS)

test-watch: ## Watch unit/API tests
	$(NPM) run test:watch -- $(ARGS)

test-hooks: ## Verify Git hooks in isolated temporary repositories
	$(NPM) run test:hooks

test-postgres: ## Run integration tests using the required TEST_DATABASE_URL
	$(NPM) run test:postgres

test-e2e: ## Run browser tests; supports ARGS and E2E_WEB_PORT/E2E_API_PORT
	$(NPM) run test:e2e -- $(ARGS)

browser-install: ## Install Chromium and its system dependencies for Playwright
	npx --no-install playwright install --with-deps chromium

roblox-test: ## Run Roblox tests and parity checks (requires Lua)
	$(NPM) run test:roblox -- $(ARGS)

roblox-build: ## Build the Roblox XML place using the existing Node.js builder
	$(NPM) run roblox:build -- $(ARGS)

roblox-serve: ## Start Rojo for Roblox Studio
	$(NPM) run roblox:serve -- $(ARGS)

compose-config: ## Validate Compose without printing resolved secrets
	$(COMPOSE) config --quiet

docker-build: ## Build production images without changing running containers
	$(COMPOSE) build --pull=false

up: compose-config ## Start existing images and wait for services
	$(COMPOSE) up -d --no-build --wait --wait-timeout "$(WAIT_TIMEOUT)"

deploy: compose-config ## Build and deploy the current checkout, then wait for services
	$(COMPOSE) up -d --build --wait --wait-timeout "$(WAIT_TIMEOUT)"
	$(COMPOSE) ps

down: ## Remove the Compose containers and network; retain data volumes
	$(COMPOSE) down

stop: ## Stop the stack, or just SERVICE=backend
	$(COMPOSE) stop $(SERVICE)

restart: ## Restart the stack, or just SERVICE=backend (does not rebuild)
	$(COMPOSE) restart $(SERVICE)

status: ## Show Compose service status
	$(COMPOSE) ps

logs: ## Follow recent logs; optionally select SERVICE=backend
	$(COMPOSE) logs --follow --tail=100 $(SERVICE)

health: ## Check the HTTP health endpoint; override HEALTH_URL for custom ports/hosts
	@curl --fail --silent --show-error --max-time 15 "$$HEALTH_URL"
	@printf '\n'

db-up: ## Start only the optional PostgreSQL service and wait for health
	$(COMPOSE) --profile persistence up -d --wait --wait-timeout "$(WAIT_TIMEOUT)" postgres

db-stop: ## Stop the optional PostgreSQL service, preserving its volume
	$(COMPOSE) --profile persistence stop postgres

db-shell: ## Open psql in the running Compose PostgreSQL container
	$(COMPOSE) --profile persistence exec postgres sh -c 'exec psql -U "$$POSTGRES_USER" -d "$$POSTGRES_DB"'

backup: ## Archive local BACKUP_SOURCE; requires BACKUP_FILE=/secure/path/name.tar.gz
	@test -n "$$BACKUP_FILE" || { echo 'Set BACKUP_FILE=/secure/path/name.tar.gz' >&2; exit 1; }
	@umask 077; sh scripts/backup-data.sh "$$BACKUP_SOURCE" "$$BACKUP_FILE"

backup-check: ## Check that BACKUP_FILE is a readable tar.gz archive
	@test -n "$$BACKUP_FILE" || { echo 'Set BACKUP_FILE=/secure/path/name.tar.gz' >&2; exit 1; }
	@sh scripts/validate-backup.sh "$$BACKUP_FILE"

docker-backup: ## Archive /app/data from the running backend; requires BACKUP_FILE
	@test -n "$$BACKUP_FILE" || { echo 'Set BACKUP_FILE=/secure/path/name.tar.gz' >&2; exit 1; }
	@case "$$BACKUP_FILE" in *.tar.gz) ;; *) echo 'BACKUP_FILE must end in .tar.gz' >&2; exit 1 ;; esac; \
		umask 077; \
		backup_tmp=$$(mktemp "$$BACKUP_FILE.tmp.XXXXXX") || exit 1; \
		trap 'rm -f "$$backup_tmp"' EXIT; \
		trap 'exit 1' HUP INT TERM; \
		$(COMPOSE) exec -T backend tar -czf - -C /app data > "$$backup_tmp" && \
		tar -tzf "$$backup_tmp" > /dev/null && \
		mv -- "$$backup_tmp" "$$BACKUP_FILE"
