#!/usr/bin/env bash
set -euo pipefail
umask 077

: "${BACKUP_TARGET:?BACKUP_TARGET is required}"
: "${AGE_PUBLIC_KEY:?AGE_PUBLIC_KEY is required}"
: "${APP_NAMESPACE:?APP_NAMESPACE is required}"
: "${APP_NAME:?APP_NAME is required}"
RETENTION_DAYS=${RETENTION_DAYS:-14}
SSH_PORT=${SSH_PORT:-22}
SSH_USER_HOST=${BACKUP_TARGET%%:*}
REMOTE_DIR=${BACKUP_TARGET#*:}
case "$SSH_USER_HOST" in ''|*[!a-zA-Z0-9_.@-]*) echo 'Invalid SSH target' >&2; exit 1 ;; esac
case "$REMOTE_DIR" in /*) ;; *) echo 'Backup directory must be absolute' >&2; exit 1 ;; esac
case "$REMOTE_DIR" in *[!a-zA-Z0-9_./-]*) echo 'Unsupported backup directory characters' >&2; exit 1 ;; esac
case "$REMOTE_DIR" in *'/../'*|*/..|*'/./'*|*/.) echo 'Backup directory must be canonical' >&2; exit 1 ;; esac
case "$REMOTE_DIR" in */tractor-game/solo) ;; *) echo 'Backup directory must end in /tractor-game/solo' >&2; exit 1 ;; esac
case "$RETENTION_DAYS" in ''|*[!0-9]*) echo 'Invalid retention period' >&2; exit 1 ;; esac
[ "$RETENTION_DAYS" -ge 1 ] || exit 1
STAMP=$(date -u +%Y%m%d-%H%M%S)
STAGE="$REMOTE_DIR/.in-progress-$STAMP"
FINAL="$REMOTE_DIR/$STAMP"
WORK=$(mktemp -d)
complete=false

cp /etc/tractor-backup-ssh/id_ed25519 "$WORK/id_ed25519"
chmod 600 "$WORK/id_ed25519"
# SOPS values sometimes omit the final newline required by OpenSSH.
if [ -n "$(tail -c 1 "$WORK/id_ed25519")" ]; then printf '\n' >> "$WORK/id_ed25519"; fi
remote() {
  ssh -T -i "$WORK/id_ed25519" -p "$SSH_PORT" \
    -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes \
    -o UserKnownHostsFile=/etc/tractor-backup-ssh/known_hosts \
    -o ConnectTimeout=15 -o ServerAliveInterval=30 -o ServerAliveCountMax=3 \
    "$SSH_USER_HOST" "$@"
}
cleanup() {
  rc=$?
  if [ "$complete" != true ]; then remote "rm -rf '$STAGE'" >/dev/null 2>&1 || true; fi
  rm -rf "$WORK"
  exit "$rc"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

kubectl -n "$APP_NAMESPACE" wait --for=condition=Ready pod -l "app=$APP_NAME" --timeout=120s >/dev/null
POD=$(kubectl -n "$APP_NAMESPACE" get pod -l "app=$APP_NAME" --field-selector=status.phase=Running -o jsonpath='{.items[0].metadata.name}')
[ -n "$POD" ] || { echo 'No ready application pod' >&2; exit 1; }
echo "Capturing online solo snapshot ($STAMP); application stays running."
kubectl -n "$APP_NAMESPACE" exec "$POD" -c backend -- node /app/backend/dist/solo-backup-client.js \
  | age -r "$AGE_PUBLIC_KEY" > "$WORK/tractor-solo.tar.gz.age"
sha256sum "$WORK/tractor-solo.tar.gz.age" | awk '{print $1 "  tractor-solo.tar.gz.age"}' > "$WORK/SHA256SUMS"
remote "mkdir -p '$REMOTE_DIR' && mkdir '$STAGE' && chmod 700 '$STAGE'"
remote "cat > '$STAGE/tractor-solo.tar.gz.age'" < "$WORK/tractor-solo.tar.gz.age"
remote "cat > '$STAGE/SHA256SUMS'" < "$WORK/SHA256SUMS"
remote "cd '$STAGE' && sha256sum -c SHA256SUMS >/dev/null && mv '$STAGE' '$FINAL' && chmod 700 '$FINAL'"
complete=true

# Scope pruning to this application's completed timestamp directories only.
# Always retain at least one completed backup, even after a long outage.
remote bash -s -- "$REMOTE_DIR" "$RETENTION_DAYS" "$STAMP" <<'SH'
set -eu
directory=$1
days=$2
current=$3
remaining=$(find "$directory" -mindepth 1 -maxdepth 1 -type d -name '????????-??????' | wc -l)
find "$directory" -mindepth 1 -maxdepth 1 -type d -name '????????-??????' -mtime "+$days" | sort | while IFS= read -r path; do
  name=${path##*/}
  case "$name" in *[!0-9-]*) continue ;; esac
  if [ "$name" != "$current" ] && [ "$remaining" -gt 1 ]; then
    rm -rf -- "$path"
    remaining=$((remaining - 1))
  fi
done
SH
echo "Encrypted solo snapshot verified off-cluster: $STAMP (retention $RETENTION_DAYS days)."
