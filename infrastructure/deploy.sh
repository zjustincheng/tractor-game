#!/usr/bin/env sh
set -eu

root_dir="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
compose_file="$root_dir/docker-compose.yml"

docker compose -f "$compose_file" config --quiet
docker compose -f "$compose_file" up -d --build --wait --wait-timeout "${WAIT_TIMEOUT:-120}"
docker compose -f "$compose_file" ps

