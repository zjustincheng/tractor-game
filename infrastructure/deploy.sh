#!/usr/bin/env sh
set -eu

compose_file="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)/compose.yaml"
root_dir="$(CDPATH= cd -- "$(dirname -- "$compose_file")/.." && pwd)"

docker compose --project-directory "$root_dir" -f "$compose_file" config --quiet
docker compose --project-directory "$root_dir" -f "$compose_file" up -d --build
docker compose --project-directory "$root_dir" -f "$compose_file" ps

