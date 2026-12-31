#!/bin/sh
# Says how much of the CI a pull request needs, by what it changes. CI (the
# "What changed" job) reads the answer:
#
#   docs  only docs/, .changeset/ and top-level Markdown files changed
#   site  also website/, the website's image script, or the website's own
#         checks (scripts/website.ts, check-website.ts, policy.ts and their
#         tests), nothing else
#   web   also the web view's code and its tests (src/, tests/), but none
#         of the files the Rust checks read (below): everything runs but
#         the Rust checks
#   core  only Rust code and scripts/ (and docs or site files), none of the
#         files the web view reads (below): everything runs but the browser
#         tests, which fake the Rust side
#   app   anything else: the app's settings, the workflows, the tooling
#
# It fails safe: if the changed files can't be listed, the answer is app.
# Renames are listed as a delete plus an add (--no-renames), so moving an app
# file into website/ or docs/ still counts as a change to the app.
#
# Usage: scripts/ci-app-changed.sh <base commit> <head commit>
base=$1
head=$2
# core.quotepath=off: a non-ASCII name (docs/café.md) is listed as it is, not as "\303\251"-style
# escapes that no pattern below would match. (A name with a newline is still quoted: it counts as app.)
if ! files=$(git -c core.quotepath=off diff --name-only --no-renames "$base...$head" 2>/dev/null); then
  echo app
  exit 0
fi
not_docs='^(docs/|\.changeset/|[^/]+\.md$)'
# The website's own checks count as the site: a site run tests them (CI, the
# "Web checks" job runs their Vitest files).
not_site='^(website/|scripts/build-website-images\.sh$|scripts/(website|website\.test|check-website|policy|policy\.test)\.ts$)'
# The web view's code and its tests, which the Rust checks don't read.
web='^(src|tests)/'
# Files under src/ and tests/ that the Rust checks do read, so a change to
# one is an app change: the bindings the Rust types generate, the browser
# tests' fixtures and the Settings defaults Rust writes for them, and any
# Rust file there. scripts/ciAppChanged.test.ts tries each such path the
# Rust code writes as a literal and fails if this list misses one.
rust_reads='^(src/platform/tauri/bindings\.ts$|tests/browser/fixtures/|tests/browser/settingsDefaults\.json$)|\.rs$'
# Rust code and scripts, which the browser tests don't run.
core='^(crates|src-tauri|fuzz|vendor|scripts|\.cargo)/|^Cargo\.(toml|lock)$'
# Files in those folders that the web view does read, so a change to one is
# an app change: the app's settings (the versions shown, the window). The same
# test tries each path outside src/ and tests/ that the web view imports.
web_reads='^src-tauri/[^/]*\.json$'
# Anything that is neither docs, site, web nor core makes it an app change.
rest=$(printf '%s\n' "$files" | grep -vE "$not_docs" | grep -vE "$not_site" || true)
other=$(printf '%s\n' "$rest" | grep -vE "$web" || true)
read_by_rust=$(printf '%s\n' "$rest" | grep -E "$rust_reads" || true)
not_core=$(printf '%s\n' "$rest" | grep -vE "$core" || true)
read_by_web=$(printf '%s\n' "$rest" | grep -E "$web_reads" || true)
if [ -n "$rest" ] && [ -z "$not_core" ] && [ -z "$read_by_web" ]; then
  echo core
elif [ -n "$other" ] || [ -n "$read_by_rust" ]; then
  echo app
elif [ -n "$rest" ]; then
  echo web
elif printf '%s\n' "$files" | grep -qE "$not_site"; then
  echo site
else
  echo docs
fi
