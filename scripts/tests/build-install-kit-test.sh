#!/bin/sh
set -eu
root=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT HUP INT TERM
mkdir "$tmp/bin"
cat > "$tmp/bin/docker" <<'DOCKER'
#!/bin/sh
set -eu
printf '%s\n' "$*" >> "$CALLS"
case "$1" in
 build) case "$*" in *standalone.Dockerfile*) exit "${WRAPPER_EXIT:-0}" ;; esac ;;
 image) case "$*" in *io.ecosystem.build-profile*) echo "${FAKE_PROFILE-olive.adaptive.integrated}" ;; *installation-variant*) echo "${FAKE_VARIANT-standalone}" ;; *database-type*) echo postgres ;; *session-type*) echo redis ;; *) echo sha256:abc ;; esac ;;
 save) printf image > "$3" ;;
esac
DOCKER
chmod +x "$tmp/bin/docker"
PATH="$tmp/bin:$PATH"; export PATH
export CALLS="$tmp/calls"
"$root/scripts/build-install-kit.sh" yourtask:v1.2.3 "$tmp/built"
base=$(awk '/^build -t / {print $3}' "$CALLS")
case "$base" in local/yourtask-kit:base-*) ;; *) exit 1 ;; esac
grep -Fqx "build -f $root/deploy/release-variants/standalone.Dockerfile --build-arg BASE_IMAGE=$base -t yourtask:v1.2.3 $root" "$CALLS"
grep -Fqx "image rm $base" "$CALLS"
(cd "$tmp/built" && sha256sum --check --quiet SHA256SUMS)
: > "$CALLS"
if WRAPPER_EXIT=1 "$root/scripts/build-install-kit.sh" yourtask:v1.2.3 "$tmp/incomplete"; then exit 1; fi
test ! -e "$tmp/incomplete"
grep -Fqx "image rm $(awk '/^build -t / {print $3}' "$CALLS")" "$CALLS"
: > "$CALLS"
"$root/scripts/build-install-kit.sh" yourtask:v1.2.3 "$tmp/export" --no-build
if grep -q '^build ' "$CALLS"; then exit 1; fi
grep -qx 'YOURTASK_DATABASE_TYPE=postgres' "$tmp/export/.env.example"
grep -qx 'YOURTASK_SESSION_TYPE=redis' "$tmp/export/.env.example"
if FAKE_VARIANT=full-workspace "$root/scripts/build-install-kit.sh" yourtask:v1.2.3 "$tmp/rejected" --no-build; then exit 1; fi
test ! -e "$tmp/rejected"
if FAKE_VARIANT='' "$root/scripts/build-install-kit.sh" yourtask:v1.2.3 "$tmp/unlabelled" --no-build; then exit 1; fi
test ! -e "$tmp/unlabelled"
if FAKE_PROFILE='' "$root/scripts/build-install-kit.sh" yourtask:v1.2.3 "$tmp/no-profile" --no-build; then exit 1; fi
test ! -e "$tmp/no-profile"
