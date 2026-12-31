#!/usr/bin/env bash
# Keeps CI from compiling the C libraries again on every run. Cargo rebuilds
# them for two reasons that have nothing to do with their code:
#
# - A checkout gives every file a new date, so our SQLite wrapper (vendor/)
#   always looks changed. On Windows a restored cache does the same to the
#   folders of the crates it keeps, and AWS-LC's build looks at those.
# - rust-cache drops whatever is built from a folder in the repository.
#   SQLite, compiled with optimizations, took about a minute, twice a run.
#
# `restore`, after rust-cache, gives those files and folders an old date and
# puts SQLite's build back. `save`, as the job's last step, copies it to a
# folder that rust-cache saves (`cache-directories`). The caches' key has the
# hash of vendor/, so a changed wrapper starts a new cache instead of being
# taken for the old one.
set -euo pipefail
cd "$(dirname "$0")/.."

kept="$HOME/.cache/ci-sqlite"
old=200607240000

case "${1:-}" in
  restore)
    find vendor -exec touch -t "$old" {} +
    sources="${CARGO_HOME:-$HOME/.cargo}/registry/src"
    if [ -d "$sources" ]; then
      find "$sources" -mindepth 2 -type d -path '*-sys-*' -exec touch -t "$old" {} +
    fi
    ls -ld "$sources"/*/aws-lc-sys-*/ "$sources"/*/aws-lc-sys-*/{aws-lc,builder} || true # temporary
    if [ -d "$kept/target" ]; then
      mkdir -p target
      cp -Rp "$kept/target/." target/
      echo "ci-cargo-cache: put SQLite's build back"
    else
      echo "ci-cargo-cache: no SQLite build kept yet"
    fi
    ;;
  save)
    rm -rf "$kept"
    # target/<profile>, or target/<system>/<profile> for a chosen system.
    for built in target/*/build/libsqlite3-sys target/*/*/build/libsqlite3-sys; do
      [ -d "$built" ] || continue
      mkdir -p "$kept/$(dirname "$built")"
      cp -Rp "$built" "$kept/$(dirname "$built")/"
      echo "ci-cargo-cache: kept $built"
    done
    ;;
  *)
    echo "usage: $0 restore|save" >&2
    exit 2
    ;;
esac
