#!/bin/sh
# Everything, before every commit (`bun run check`). The web and Rust checks
# run side by side (they print in turn when both are done), then the browser
# tests on 4 workers. The browser tests never run beside a Rust build: their
# timing tests fail more often on a busy Mac (docs/ROADMAP.md → Flaky
# tests), and 4 workers is the most the owner's Mac takes (AGENTS.md →
# Testing).
#
# On macOS, Rust keeps every build's object files in target/debug/deps for
# debug info and never removes the old ones, a few thousand per rebuild.
# Past MAX_DEPS files the folder is cleaned first: one full build (about a
# minute and a half) instead of a folder that slows anything listing it.
# `CHECK_MAX_DEPS` changes the limit (to try the clean on a small folder).
set -u
cd "$(dirname "$0")/.."

MAX_DEPS=${CHECK_MAX_DEPS:-200000}
deps=target/debug/deps
if [ -d "$deps" ]; then
  count=$(find "$deps" -mindepth 1 -maxdepth 1 | wc -l | tr -d ' ')
  if [ "$count" -gt "$MAX_DEPS" ]; then
    echo "check: $deps holds $count files (more than $MAX_DEPS); running cargo clean first"
    cargo clean || exit 1
  fi
fi

logs=$(mktemp -d) || {
  echo "check: couldn't make a folder for the logs"
  exit 1
}
web=
rust=
# Each check runs in a process group of its own (`set -m`), so Ctrl-C
# stops the whole group: bun, Cargo, rustc, Vitest and the rest, not only
# the shell that started them.
stop() {
  for pid in $web $rust; do
    kill -TERM -- "-$pid" 2>/dev/null
  done
  for pid in $web $rust; do
    wait "$pid" 2>/dev/null
  done
}
trap 'rm -rf "$logs"' EXIT
trap 'stop; exit 130' INT TERM

echo "check: web and Rust checks, side by side"
set -m
bun run check:web >"$logs/web.log" 2>&1 &
web=$!
bun run check:rust >"$logs/rust.log" 2>&1 &
rust=$!
set +m
wait "$web"
web_status=$?
wait "$rust"
rust_status=$?

echo "check: ---- web checks (exit $web_status) ----"
cat "$logs/web.log"
echo "check: ---- Rust checks (exit $rust_status) ----"
cat "$logs/rust.log"
if [ "$web_status" -ne 0 ] || [ "$rust_status" -ne 0 ]; then
  echo "check: failed (web exit $web_status, Rust exit $rust_status); browser tests not run"
  exit 1
fi

echo "check: browser tests, 4 workers"
bun run test:browser --workers=4 || exit 1
echo "check: passed"
