#!/usr/bin/env bash
# Checks the paid client's build path (docs/PAID.md) with a made-up client:
#
# 1. A build given PAID_GOOGLE_CLIENT_FILE carries that client, and the free
#    route refuses it and any other client in its project
#    (auth::paid and auth::config tests, told what to expect).
# 2. Neither value is left in plain text in what the build wrote for
#    mail-core: the generated source, Cargo's fingerprints, the build
#    script's output, the test program and its object files.
# 3. A build without the file has no paid client.
#
# Run by CI (.github/workflows/ci.yml). It rebuilds mail-core's tests twice,
# the second time back to the ordinary build without a paid client.
set -euo pipefail
cd "$(dirname "$0")/.."

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

# Made up, and different on every run, so nothing left from an earlier run
# can be mistaken for this one.
id="5550123-madeup$RANDOM.apps.googleusercontent.com"
secret="madeup-secret-$(date +%s)-$RANDOM"
file="$tmp/client.json"
printf '{"installed":{"client_id":"%s","client_secret":"%s"}}\n' "$id" "$secret" >"$file"

echo "check-paid-build: a build with the made-up paid client"
PAID_GOOGLE_CLIENT_FILE="$file" PAID_CLIENT_EXPECTED=present PAID_CLIENT_EXPECTED_ID="$id" \
  cargo test -p mail-core --lib auth::

echo "check-paid-build: searching what the build wrote for either value"
found=$(find target \( -path '*/build/mail-core-*' -o -path '*/.fingerprint/mail-core-*' \
  -o -path '*/deps/mail_core-*' \) -type f -print0 2>/dev/null |
  xargs -0 grep -a -F -l -e "$secret" -e "$id" 2>/dev/null || true)
if [[ -n "$found" ]]; then
  echo "check-paid-build: a paid client value is in plain text in:" >&2
  echo "$found" >&2
  exit 1
fi

echo "check-paid-build: a build without the paid client"
PAID_CLIENT_EXPECTED=absent cargo test -p mail-core --lib auth::

echo "check-paid-build: passed"
