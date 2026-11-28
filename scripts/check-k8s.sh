#!/bin/sh
set -eu

root_dir="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
chart="$root_dir/charts/tractor-game"
error_log=$(mktemp)
trap 'rm -f "$error_log"' EXIT
trap 'exit 1' HUP INT TERM

# Public chart values only: no cluster connection, SOPS key, or credentials.
helm lint "$chart"
helm template tractor-game "$chart" --namespace tractor-game --set database.driver=postgres >/dev/null
helm template tractor-game "$chart" --namespace tractor-game --set database.driver=sqlite --set ingress.enabled=false >/dev/null
helm template tractor-game "$chart" --namespace tractor-game --set backup.enabled=true \
  --set backup.target=backup@localhost:/backups/tractor-game/solo \
  --set backup.sshPrivateKey=placeholder --set backup.sshKnownHosts=placeholder >/dev/null

if helm template tractor-game "$chart" --set replicaCount=2 > /dev/null 2>"$error_log"; then
  echo 'Chart incorrectly permits multiple owners of solo snapshots.' >&2
  exit 1
fi
case "$(cat "$error_log")" in
  *'replicaCount=1'*) ;;
  *) cat "$error_log" >&2; exit 1 ;;
esac
if helm template tractor-game "$chart" --set database.driver=invalid > /dev/null 2>"$error_log"; then
  echo 'Chart incorrectly accepts an unsupported database driver.' >&2
  exit 1
fi
case "$(cat "$error_log")" in
  *'database.driver must be postgres or sqlite'*) ;;
  *) cat "$error_log" >&2; exit 1 ;;
esac
echo 'Helm PostgreSQL/SQLite renders and storage safety guards passed.'
