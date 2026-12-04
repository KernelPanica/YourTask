#!/bin/sh
# Build/export a release; resulting directory needs Docker + Compose only, no source tree.
set -eu
if [ "$#" -lt 2 ] || [ "$#" -gt 3 ]; then
  echo 'Usage: scripts/build-install-kit.sh IMAGE OUTPUT_DIRECTORY [--no-build]' >&2
  exit 2
fi
image=$1
output=$2
case "$image" in *:latest|*:VERSION|*[!a-zA-Z0-9._:/@-]*|'') echo 'Use an explicit versioned image reference.' >&2; exit 2 ;; esac
case "$image" in *:*|*@sha256:*) ;; *) echo 'Image requires an explicit version tag.' >&2; exit 2 ;; esac
root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
# Never overwrite an existing kit or installation.
mkdir "$output"
output=$(CDPATH='' cd -- "$output" && pwd)
if [ "${3:-}" != '--no-build' ]; then
  test "$#" -eq 2 || { echo 'Unknown option' >&2; exit 2; }
  docker build --build-arg "YWS_PALETTE=${YOURTASK_PALETTE:-${YWS_PALETTE:-olive}}" --build-arg "YWS_COLOR_MODE=${YOURTASK_COLOR_MODE:-${YWS_COLOR_MODE:-adaptive}}" --build-arg "YWS_CACHE_TYPE=${YOURTASK_CACHE_TYPE:-${YWS_CACHE_TYPE:-integrated}}" -t "$image" "$root"
fi
docker image inspect "$image" --format '{{.Id}}' > "$output/IMAGE_ID"
docker save -o "$output/yourtask-image.tar" "$image"
cp "$root/deploy/standalone/compose.yaml" "$root/deploy/standalone/install.sh" "$output/"
sed "s|yourtask:2026.12.02|$image|g" "$root/deploy/standalone/README.md" > "$output/README.md"
sed "s|yourtask:VERSION|$image|" "$root/deploy/standalone/.env.example" > "$output/.env.example"
cp "$root/deploy/standalone/yourtask.nginx.conf" "$output/yourtask.nginx.conf"
(cd "$output" && sha256sum yourtask-image.tar IMAGE_ID compose.yaml install.sh README.md .env.example yourtask.nginx.conf > SHA256SUMS)
echo "Install kit ready: $output"
