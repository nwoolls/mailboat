#!/usr/bin/env bash
# Everything (`bun run check`); AGENTS.md says when it's needed. The web and
# Rust checks
# run side by side (they print in turn when both are done), then the browser
# tests, on one worker per performance core. The browser tests never run beside a Rust build: their
# timing tests fail more often on a busy Mac (docs/ROADMAP.md → Flaky
# tests). For a while they ran on 2, then 4, after more often crashed the
# owner's Mac's window server; the crashes came from the traces' screenshots,
# now off outside CI (playwright.config.ts), and the owner lifted the limit
# (2026-12-31).
#
# On macOS, Rust keeps every build's object files in target/debug/deps for
# debug info and never removes the old ones, a few thousand per rebuild.
# Past MAX_DEPS files the folder is cleaned first: one full build (about a
# minute and a half) instead of a folder that slows anything listing it.
# `CHECK_MAX_DEPS` changes the limit (to try the clean on a small folder).
#
# Bash, not sh: stopping the checks relies on job control (`set -m`), which
# dash, Linux's sh, turns off when there's no terminal.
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
# While the checks start, a Ctrl-C is only noted: a check started but not
# yet in $web or $rust would be missed. Once both are recorded, it stops them.
interrupted=
trap 'interrupted=1' INT TERM

echo "check: web and Rust checks, side by side"
set -m
case $- in
*m*) ;;
*)
  echo "check: job control is off in this shell, so Ctrl-C couldn't stop the checks"
  exit 1
  ;;
esac
bun run check:web >"$logs/web.log" 2>&1 &
web=$!
bun run check:rust >"$logs/rust.log" 2>&1 &
rust=$!
set +m
trap 'stop; exit 130' INT TERM
if [ -n "$interrupted" ]; then
  stop
  exit 130
fi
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

# Apple's performance cores; elsewhere, half of what the system counts.
workers=$(sysctl -n hw.perflevel0.physicalcpu 2>/dev/null) ||
  workers=$((($(getconf _NPROCESSORS_ONLN) + 1) / 2))
echo "check: browser tests, workers: $workers"
bun run test:browser --workers="$workers" || exit 1
echo "check: passed"
