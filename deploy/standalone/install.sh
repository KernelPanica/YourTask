#!/bin/sh
set -eu
cd "$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)"
case "${1:-}" in
  load)
    sha256sum -c SHA256SUMS
    docker load -i yourtask-image.tar
    ;;
  init)
    test -f .env || { echo 'Copy .env.example to .env and configure it first.' >&2; exit 1; }
    # Only new installations. Existing ticket links must keep their prefix.
    if [ ! -d data ] && [ -t 0 ]; then
      prefix=$(sed -n 's/^YOURTASK_KEY_PREFIX=//p' .env | tail -1)
      printf 'Ticket prefix [%s]: ' "${prefix:-TASK}"
      read -r choice
      choice=${choice:-${prefix:-TASK}}
      printf '%s\n' "$choice" | LC_ALL=C grep -Eq '^[A-Z][A-Z0-9]{0,9}$' || { echo 'Invalid ticket prefix' >&2; exit 1; }
      if grep -q '^YOURTASK_KEY_PREFIX=' .env; then
        sed -i "s/^YOURTASK_KEY_PREFIX=.*/YOURTASK_KEY_PREFIX=$choice/" .env
      else
        printf '\nYOURTASK_KEY_PREFIX=%s\n' "$choice" >> .env
      fi
    fi
    image=$(docker compose config --images yourtask)
    mkdir -p data
    docker run --rm --user 0 --entrypoint sh -v "$PWD/data:/data" "$image" -c 'chown 1000:1000 /data && chmod 700 /data'
    ;;
  start) docker compose up -d --wait --wait-timeout 120 ;;
  stop) docker compose stop ;;
  status) docker compose ps ;;
  logs) docker compose logs --tail 100 yourtask ;;
  *) echo 'Usage: ./install.sh load|init|start|stop|status|logs' >&2; exit 2 ;;
esac
