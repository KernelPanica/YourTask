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
    python3 - "$temporary/archive.tar" "$temporary/data" "$target_path" <<'PY'
import ctypes
import hashlib
import json
import os
import re
from pathlib import Path, PurePosixPath
import sqlite3
import sys
import tarfile

archive, output, target = map(Path, sys.argv[1:])
with tarfile.open(archive, "r:") as bundle:
    for member in bundle:
        path = PurePosixPath(member.name)
        if path.is_absolute() or ".." in path.parts or not (member.isfile() or member.isdir()):
            raise SystemExit("Unsafe archive member")
        if member.isdir():
            (output / path).mkdir(parents=True, exist_ok=True)
            continue
        destination = output / path
        destination.parent.mkdir(parents=True, exist_ok=True)
        source = bundle.extractfile(member)
        if source is None:
            raise SystemExit("Unable to read archive member")
        # Reject duplicate paths and links rather than overwriting extracted data.
        with source, destination.open("xb") as file:
            while chunk := source.read(1024 * 1024):
                file.write(chunk)
for db in output.rglob("*"):
    if not db.is_file() or db.suffix.lower() not in {".db", ".sqlite", ".sqlite3"}:
        continue
    connection = sqlite3.connect(db.resolve().as_uri() + "?mode=ro", uri=True)
    try:
        results = connection.execute("PRAGMA integrity_check").fetchall()
        if results != [("ok",)]:
            raise SystemExit(f"SQLite integrity check failed: {db.name}")
    finally:
        connection.close()
manifest_path = output / "backup-manifest.json"
if manifest_path.exists():
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    if manifest.get("version") != 1 or manifest.get("database") != "yourtask.db":
        raise SystemExit("Invalid backup manifest")
    database = output / "yourtask.db"
    if not database.is_file():
        raise SystemExit("Backup database is missing")
    connection = sqlite3.connect(database.resolve().as_uri() + "?mode=ro", uri=True)
    try:
        rows = connection.execute("SELECT storage_key, sha256, size FROM attachments").fetchall()
    finally:
        connection.close()
    if len(rows) != manifest.get("attachments"):
        raise SystemExit("Backup attachment count does not match manifest")
    for key, expected_hash, expected_size in rows:
        if not re.fullmatch(r"[a-zA-Z0-9-]+", key):
            raise SystemExit("Invalid attachment identifier")
        path = output / "attachments" / "files" / key[:2] / key
        if not path.is_file() or path.stat().st_size != expected_size:
            raise SystemExit("Backup attachment is missing or incomplete")
        digest = hashlib.sha256()
        with path.open("rb") as file:
            while chunk := file.read(1024 * 1024):
                digest.update(chunk)
        if digest.hexdigest() != expected_hash:
            raise SystemExit("Backup attachment checksum mismatch")
# Publish the fully authenticated and validated directory without replacing another path.
libc = ctypes.CDLL(None, use_errno=True)
renameat2 = getattr(libc, "renameat2", None)
if renameat2 is None:
    raise SystemExit("Atomic no-replace rename is unavailable")
renameat2.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
renameat2.restype = ctypes.c_int
if renameat2(-100, os.fsencode(output), -100, os.fsencode(target), 1) != 0:
    error = ctypes.get_errno()
    raise OSError(error, os.strerror(error), str(target))
PY
    ;;
  *) usage;;
esac
