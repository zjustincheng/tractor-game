#!/bin/sh
set -eu

root_dir="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
if ! git -C "$root_dir" diff --quiet HEAD -- || [ -n "$(git -C "$root_dir" ls-files --others --exclude-standard)" ]; then
  echo 'Commit source changes before publishing production images so Git revision tags identify the built source.' >&2
  exit 1
fi
image_tag=${IMAGE_TAG:-$(git -C "$root_dir" rev-parse --short=12 HEAD)}
registry_port=${REGISTRY_PORT:-15000}
case "$image_tag" in
  ''|*[!a-zA-Z0-9_.-]*) echo 'IMAGE_TAG must be a Docker tag.' >&2; exit 1 ;;
esac
forward_log=$(mktemp)
kubectl --context default -n kube-system port-forward service/local-registry "$registry_port:5000" >"$forward_log" 2>&1 &
forward_pid=$!
trap 'kill "$forward_pid" 2>/dev/null || true; rm -f "$forward_log"' EXIT
trap 'exit 1' HUP INT TERM

attempt=0
until curl --fail --silent "http://127.0.0.1:$registry_port/v2/" > /dev/null; do
  if ! kill -0 "$forward_pid" 2>/dev/null || [ "$attempt" -ge 30 ]; then
    cat "$forward_log" >&2
    exit 1
  fi
  attempt=$((attempt + 1))
  sleep 1
done
kill -0 "$forward_pid"

for component in backend frontend backup; do
  image="127.0.0.1:$registry_port/tractor-game-$component:$image_tag"
  docker build -f "$root_dir/infrastructure/$component.Dockerfile" -t "$image" "$root_dir"
  docker push "$image"
done
echo "Published Tractor frontend, backend, and backup images with tag $image_tag to the cluster's local-registry."
