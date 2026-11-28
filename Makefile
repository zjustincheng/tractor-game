.DEFAULT_GOAL := help

NPM ?= npm
COMPOSE ?= docker compose -f docker-compose.yml
ARGS ?=
SERVICE ?=
WAIT_TIMEOUT ?= 120
HEALTH_URL ?= https://tractor.culater.cc/api/health
BACKUP_SOURCE ?= backend/data/matches
BACKUP_FILE ?=
KUBECTL ?= kubectl --context default
HELMFILE ?= helmfile
K8S_NAMESPACE ?= tractor-game
K8S_CHART ?= charts/tractor-game
K8S_ADDR ?= 192.168.2.56
IMAGE_TAG ?= $(shell git rev-parse --short=12 HEAD)
export IMAGE_TAG
export BACKUP_SOURCE BACKUP_FILE HEALTH_URL

.PHONY: help install hooks dev build start check lint typecheck format format-check \
	secrets test test-watch test-hooks test-postgres test-e2e browser-install \
	roblox-test roblox-build roblox-serve compose-config docker-build up deploy \
	down stop restart status logs health db-up db-stop db-shell backup backup-check docker-backup

.PHONY: compose-deploy compose-health k8s-lint k8s-validate k8s-template k8s-diff k8s-push k8s-deploy k8s-release k8s-status k8s-logs k8s-restart k8s-check k8s-backup k8s-data-backup k8s-backup-now k8s-migration-cleanup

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

docker-build: ## Build application images locally without replacing containers
	$(COMPOSE) build --pull=false

up: compose-config ## Start existing local Compose images and wait for services
	$(COMPOSE) up -d --no-build --wait --wait-timeout "$(WAIT_TIMEOUT)"

deploy: ## Build, publish to the cluster registry, and deploy with Helmfile
	$(MAKE) k8s-release

compose-deploy: compose-config ## Build/start the local Docker Compose dev/test stack
	$(COMPOSE) up -d --build --wait --wait-timeout "$(WAIT_TIMEOUT)"
	$(COMPOSE) ps

down: ## Remove the Compose containers and network; retain data volumes
	$(COMPOSE) down

stop: ## Stop local Compose, or just SERVICE=backend
	$(COMPOSE) stop $(SERVICE)

restart: ## Restart local Compose, or just SERVICE=backend (does not rebuild)
	$(COMPOSE) restart $(SERVICE)

status: ## Show local Compose service status (production: k8s-status)
	$(COMPOSE) ps

logs: ## Follow local Compose logs (production: k8s-logs)
	$(COMPOSE) logs --follow --tail=100 $(SERVICE)

health: ## Check public production HTTPS health; accepts HEALTH_URL override
	@curl --fail --silent --show-error --max-time 15 "$$HEALTH_URL"
	@printf '\n'

compose-health: ## Check local Compose health on its published frontend port
	@address=$$($(COMPOSE) port frontend 80) && \
		curl --fail --silent --show-error --max-time 15 "http://$$address/api/health"
	@printf '\n'

db-up: ## Start optional local Compose PostgreSQL and wait for health
	$(COMPOSE) --profile persistence up -d --wait --wait-timeout "$(WAIT_TIMEOUT)" postgres

db-stop: ## Stop local Compose PostgreSQL, preserving its volume
	$(COMPOSE) --profile persistence stop postgres

db-shell: ## Open psql in the running Compose PostgreSQL container
	$(COMPOSE) --profile persistence exec postgres sh -c 'exec psql -U "$$POSTGRES_USER" -d "$$POSTGRES_DB"'

backup: ## Archive local BACKUP_SOURCE; requires BACKUP_FILE=/secure/path/name.tar.gz
	@test -n "$$BACKUP_FILE" || { echo 'Set BACKUP_FILE=/secure/path/name.tar.gz' >&2; exit 1; }
	@umask 077; sh scripts/backup-data.sh "$$BACKUP_SOURCE" "$$BACKUP_FILE"

backup-check: ## Check that BACKUP_FILE is a readable tar.gz archive
	@test -n "$$BACKUP_FILE" || { echo 'Set BACKUP_FILE=/secure/path/name.tar.gz' >&2; exit 1; }
	@sh scripts/validate-backup.sh "$$BACKUP_FILE"

docker-backup: ## Archive local Compose backend data; requires BACKUP_FILE=...tar.gz
	@test -n "$$BACKUP_FILE" || { echo 'Set BACKUP_FILE=/secure/path/name.tar.gz' >&2; exit 1; }
	@case "$$BACKUP_FILE" in *.tar.gz) ;; *) echo 'BACKUP_FILE must end in .tar.gz' >&2; exit 1 ;; esac; \
		umask 077; \
		backup_tmp=$$(mktemp "$$BACKUP_FILE.tmp.XXXXXX") || exit 1; \
		trap 'rm -f "$$backup_tmp"' EXIT; \
		trap 'exit 1' HUP INT TERM; \
		$(COMPOSE) exec -T backend tar -czf - -C /app data > "$$backup_tmp" && \
		tar -tzf "$$backup_tmp" > /dev/null && \
		mv -- "$$backup_tmp" "$$BACKUP_FILE"

k8s-lint: ## Lint the Helm chart with public defaults
	helm lint $(K8S_CHART)

k8s-validate: ## Validate chart renders and single-writer/database guards without cluster access
	sh scripts/check-k8s.sh

k8s-template: ## Render public chart manifests without decrypting database credentials
	helm template tractor-game $(K8S_CHART) --namespace $(K8S_NAMESPACE) --set-string image.tag="$(IMAGE_TAG)"

k8s-diff: ## Preview the Helmfile upgrade with secrets suppressed
	$(HELMFILE) diff --suppress-secrets

k8s-push: ## Build/push images through the default cluster's local-registry
	sh scripts/push-k8s-images.sh

k8s-deploy: ## Deploy the image tagged IMAGE_TAG to the default cluster using Helmfile
	$(HELMFILE) sync

k8s-release: ## Validate, publish, and deploy the current Git revision in sequence
	$(MAKE) k8s-validate
	$(MAKE) k8s-push
	$(MAKE) k8s-deploy

k8s-status: ## Show Tractor resources in the default Kubernetes cluster
	$(KUBECTL) -n $(K8S_NAMESPACE) get deployment,pod,service,ingress,pvc

k8s-logs: ## Follow backend logs in Kubernetes
	$(KUBECTL) -n $(K8S_NAMESPACE) logs deployment/tractor-game -c backend --follow --tail=100

k8s-restart: ## Restart Tractor and wait for the Recreate rollout
	$(KUBECTL) -n $(K8S_NAMESPACE) rollout restart deployment/tractor-game
	$(KUBECTL) -n $(K8S_NAMESPACE) rollout status deployment/tractor-game --timeout=180s

k8s-check: ## Check LAN ingress and public HTTPS availability
	@curl --fail --silent --show-error --max-time 20 -H 'Host: tractor.culater.cc' 'http://$(K8S_ADDR)/api/health'
	@printf '\n'
	@curl --fail --silent --show-error --max-time 20 'https://tractor.culater.cc/api/health'
	@printf '\n'

k8s-backup: ## Dump the Tractor PostgreSQL database; requires BACKUP_FILE (custom-format dump)
	@test -n "$$BACKUP_FILE" || { echo 'Set BACKUP_FILE=/secure/path/tractor.dump' >&2; exit 1; }
	@umask 077; \
		backup_tmp=$$(mktemp "$$BACKUP_FILE.tmp.XXXXXX") || exit 1; \
		trap 'rm -f "$$backup_tmp"' EXIT; \
		trap 'exit 1' HUP INT TERM; \
		$(KUBECTL) -n database exec statefulset/postgres -- pg_dump -U postgres -Fc tractor_game > "$$backup_tmp" && \
		mv -- "$$backup_tmp" "$$BACKUP_FILE"

k8s-data-backup: ## Capture consistent online solo state; requires BACKUP_FILE=...tar.gz
	@test -n "$$BACKUP_FILE" || { echo 'Set BACKUP_FILE=/secure/path/tractor-data.tar.gz' >&2; exit 1; }
	@case "$$BACKUP_FILE" in *.tar.gz) ;; *) echo 'BACKUP_FILE must end in .tar.gz' >&2; exit 1 ;; esac; \
		umask 077; \
		backup_tmp=$$(mktemp "$$BACKUP_FILE.tmp.XXXXXX") || exit 1; \
		trap 'rm -f "$$backup_tmp"' EXIT; \
		trap 'exit 1' HUP INT TERM; \
		$(KUBECTL) -n $(K8S_NAMESPACE) exec deployment/tractor-game -c backend -- node /app/backend/dist/solo-backup-client.js > "$$backup_tmp" && \
		tar -tzf "$$backup_tmp" > /dev/null && \
		mv -- "$$backup_tmp" "$$BACKUP_FILE"

k8s-backup-now: ## Run the scheduled encrypted/off-cluster solo backup immediately
	@job="tractor-game-solo-manual-$$(date -u +%Y%m%d%H%M%S)"; \
		$(KUBECTL) -n $(K8S_NAMESPACE) create job --from=cronjob/tractor-game-solo-backup "$$job" && \
		$(KUBECTL) -n $(K8S_NAMESPACE) wait --for=condition=Complete "job/$$job" --timeout=900s

k8s-migration-cleanup: ## Dry-run retired Compose data cleanup; pass ARGS=--apply after 2026-12-29 UTC
	python3 scripts/prune-migration-data.py $(ARGS)
