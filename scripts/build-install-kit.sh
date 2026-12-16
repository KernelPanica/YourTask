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
auth_mode=${YOURTASK_AUTH_MODE:-external}
case "$auth_mode" in
  external) ;;
  integrated)
    kit=${INTEGRATED_AUTH_KIT:?Set INTEGRATED_AUTH_KIT to a built integrated-auth kit}
    test -f "$kit/install.mjs" && test -f "$kit/consumer-install.sh" && test -f "$kit/consumer-install.mjs" && test -f "$kit/installer.id" && test -f "$kit/manifest.json" && test -f "$kit/image.tar" || { echo 'Incomplete integrated-auth kit' >&2; exit 1; }
    ;;
  *) echo 'YOURTASK_AUTH_MODE must be external or integrated' >&2; exit 2 ;;
esac
# Never overwrite an existing kit or installation.
mkdir "$output"
output=$(CDPATH='' cd -- "$output" && pwd)
if [ "${3:-}" != '--no-build' ]; then
  test "$#" -eq 2 || { echo 'Unknown option' >&2; exit 2; }
  version=${image##*:}
  if ! printf '%s\n' "$version" | grep -Eq '^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$'; then version=; fi
  docker build --build-arg "PRODUCT_VERSION=$version" --build-arg "YWS_PALETTE=${YOURTASK_PALETTE:-${YWS_PALETTE:-olive}}" --build-arg "YWS_COLOR_MODE=${YOURTASK_COLOR_MODE:-${YWS_COLOR_MODE:-adaptive}}" --build-arg "YWS_DATABASE_TYPE=${YOURTASK_DATABASE_TYPE:-${YWS_DATABASE_TYPE:-integrated}}" --build-arg "YWS_SESSION_TYPE=${YOURTASK_SESSION_TYPE:-${YWS_SESSION_TYPE:-integrated}}" --build-arg "YWS_CACHE_TYPE=${YOURTASK_CACHE_TYPE:-${YWS_CACHE_TYPE:-integrated}}" -t "$image" "$root"
fi
docker image inspect "$image" --format '{{.Id}}' > "$output/IMAGE_ID"
docker save -o "$output/yourtask-image.tar" "$image"
cp "$root/deploy/standalone/compose.yaml" "$root/deploy/standalone/compose.storage.yaml" "$root/deploy/standalone/install.sh" "$root/deploy/standalone/setup-updater.sh" "$output/"
sed "s|yourtask:2026.12.02|$image|g" "$root/deploy/standalone/README.md" > "$output/README.md"
sed "s|yourtask:VERSION|$image|" "$root/deploy/standalone/.env.example" > "$output/.env.example"
# Match image contents even when exporting an already built release.
for field in database session; do
  selected=$(docker image inspect "$image" --format "{{index .Config.Labels \"net.yws.$field-type\"}}")
  case "$field:$selected" in database:postgres|database:sqlite|database:integrated|session:integrated|session:redis) ;; *:) selected=integrated ;; *) echo "Invalid $field type label" >&2; exit 1 ;; esac
  variable=$(printf '%s' "$field" | tr '[:lower:]' '[:upper:]')
  sed -i "s/^YOURTASK_${variable}_TYPE=.*/YOURTASK_${variable}_TYPE=$selected/" "$output/.env.example"
done
cp "$root/deploy/standalone/yourtask.nginx.conf" "$output/yourtask.nginx.conf"
(cd "$output" && sha256sum yourtask-image.tar IMAGE_ID compose.yaml compose.storage.yaml install.sh setup-updater.sh README.md .env.example yourtask.nginx.conf > SHA256SUMS)
if [ "$auth_mode" = integrated ]; then
  mkdir "$output/integrated-auth"
  for file in install.mjs consumer-install.mjs consumer-install.sh installer.id image.tar manifest.json README.md; do
   test -f "$kit/$file" || { echo "Missing integrated-auth kit file: $file" >&2; exit 1; }
   cp "$kit/$file" "$output/integrated-auth/$file"
  done
  cp "$root/deploy/standalone/install-integrated.mjs" "$output/"
  cp "$kit/consumer-install.sh" "$output/install-integrated.sh"
fi
echo "Install kit ready: $output"
