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
