#!/usr/bin/env bash
# Encrypted archive of an already consistent data snapshot.
set -euo pipefail
umask 077

usage() {
  echo "Usage: $0 backup DATA_DIR ARCHIVE.gpg KEY_FILE | restore ARCHIVE.gpg NEW_DIR KEY_FILE" >&2
  exit 2
}
[[ $# == 4 ]] || usage
mode=$1
source_path=$(realpath -e -- "$2")
target_parent=$(realpath -e -- "$(dirname -- "$3")")
target_path="$target_parent/$(basename -- "$3")"
key_path=$(realpath -e -- "$4")
[[ -f $key_path && -s $key_path ]] || { echo 'Key file must be a non-empty regular file.' >&2; exit 1; }
[[ ! -e $target_path && ! -L $target_path ]] || { echo 'Destination already exists.' >&2; exit 1; }
[[ -d $target_parent ]] || { echo 'Destination parent does not exist.' >&2; exit 1; }

case $mode in
  backup)
    [[ -d $source_path ]] || { echo 'Data source must be a directory.' >&2; exit 1; }
    case "$key_path/" in "$source_path/"*) echo 'Key must be outside the data directory.' >&2; exit 1;; esac
    case "$target_path/" in "$source_path/"*) echo 'Archive must be outside the data directory.' >&2; exit 1;; esac
    # Links can point outside the snapshot or change during archiving.
    if find "$source_path" -type l -print -quit | grep -q .; then
      echo 'Snapshot contains symbolic links; include their files directly.' >&2
      exit 1
    fi
    temporary=$(mktemp "${target_path}.tmp.XXXXXXXX")
    trap 'rm -f -- "$temporary"' EXIT
    tar -C "$source_path" --format=posix --hard-dereference --no-acls --no-xattrs -cf - . |
      gpg --batch --yes --no-symkey-cache --pinentry-mode loopback --passphrase-file "$key_path" --symmetric --cipher-algo AES256 --output "$temporary"
    # A hard link publishes without replacing an existing file.
    ln -- "$temporary" "$target_path"
    ;;
  restore)
    [[ -f $source_path ]] || { echo 'Archive must be a regular file.' >&2; exit 1; }
    temporary=$(mktemp -d "${target_path}.tmp.XXXXXXXX")
    trap 'rm -rf -- "$temporary"' EXIT
    # Authentication must finish before archive contents are interpreted.
    gpg --batch --no-symkey-cache --pinentry-mode loopback --passphrase-file "$key_path" --decrypt --output "$temporary/archive.tar" "$source_path"
    mkdir "$temporary/data"
    node "$(dirname -- "$0")/restore-archive.mjs" "$temporary/archive.tar" "$temporary/data" "$target_path"
    ;;
  *) usage;;
esac
