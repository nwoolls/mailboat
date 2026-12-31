#!/usr/bin/env bash
# Keeps CI from compiling SQLite again on every run, for two reasons that
# have nothing to do with its code:
#
# - A checkout gives every file a new date, so our SQLite wrapper (vendor/)
#   always looks changed.
# - rust-cache drops whatever is built from a folder in the repository.
#
# Compiled with optimizations, it took about a minute, twice a run.
#
# Windows still compiles AWS-LC twice a run: its build records Windows' short
# folder names (AWS-LC~2.0), which change when a cache is restored.
#
# `restore`, after rust-cache, gives the wrapper an old date and puts
# SQLite's build back. `save`, as the job's last step, copies it to a
# folder that rust-cache saves (`cache-directories`). The caches' key has the
# hash of vendor/, so a changed wrapper starts a new cache instead of being
# taken for the old one.
set -euo pipefail
cd "$(dirname "$0")/.."

kept="$HOME/.cache/ci-sqlite"

case "${1:-}" in
  restore)
    find vendor -exec touch -t 200607240000 {} +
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
