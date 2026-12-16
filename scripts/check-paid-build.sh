#!/usr/bin/env bash
# Checks the paid client's build path (docs/PAID.md) with a made-up client:
#
# 1. A build given PAID_GOOGLE_CLIENT_FILE carries exactly that client (its
#    ID and its secret), and the free route refuses it and any other client
#    in its project (checked by the auth::paid and auth::config tests, which
#    are told what to expect).
# 2. Neither value is left in plain text in any file the build wrote for
#    mail-core, anywhere in Cargo's target folder: generated source,
#    fingerprints, the build script's output, incremental data, libraries,
#    the test program and its object files.
# 3. A client file whose path contains the client ID, as Google's download
#    name does, stops the build: Cargo records the path.
# 4. A build without the file has no paid client.
#
# Run by CI (.github/workflows/ci.yml). It builds mail-core's tests twice;
# the second build is the ordinary one, without a paid client.
set -euo pipefail
cd "$(dirname "$0")/.."

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

# Made up, and different on every run, so nothing left from an earlier run
# can be mistaken for this one.
id="5550123-madeup$RANDOM.apps.googleusercontent.com"
secret="madeup-secret-$(date +%s)-$RANDOM"
json=$(printf '{"installed":{"client_id":"%s","client_secret":"%s"}}' "$id" "$secret")
file="$tmp/client.json"
printf '%s\n' "$json" >"$file"

# Where Cargo really builds (CARGO_TARGET_DIR or the config may move it).
target_dir=$(cargo metadata --format-version 1 --no-deps |
  bun -e 'console.log(JSON.parse(await Bun.stdin.text()).target_directory)')

echo "check-paid-build: a build with the made-up paid client"
PAID_GOOGLE_CLIENT_FILE="$file" PAID_CLIENT_EXPECTED=present \
  PAID_CLIENT_EXPECTED_ID="$id" PAID_CLIENT_EXPECTED_SECRET="$secret" \
  cargo test -p mail-core --lib auth::

echo "check-paid-build: searching what the build wrote for either value"
scanned=0
found=()
while IFS= read -r -d '' f; do
  scanned=$((scanned + 1))
  rc=0
  grep -a -F -q -e "$secret" -e "$id" "$f" || rc=$?
  case $rc in
    0) found+=("$f") ;;
    1) ;;
    *)
      echo "check-paid-build: couldn't read $f" >&2
      exit 1
      ;;
  esac
done < <(find "$target_dir" -type f \( -path '*mail-core*' -o -path '*mail_core*' \) -print0)
if ((scanned == 0)); then
  echo "check-paid-build: found nothing of mail-core's to search in $target_dir" >&2
  exit 1
fi
if ((${#found[@]} > 0)); then
  echo "check-paid-build: a paid client value is in plain text in:" >&2
  printf '  %s\n' "${found[@]}" >&2
  exit 1
fi
echo "check-paid-build: $scanned files searched, neither value found"

echo "check-paid-build: a client file named after its ID stops the build"
named="$tmp/client_secret_${id%%.*}.json"
printf '%s\n' "$json" >"$named"
if out=$(PAID_GOOGLE_CLIENT_FILE="$named" cargo check -p mail-core 2>&1); then
  echo "check-paid-build: the build took a path containing the client ID" >&2
  exit 1
fi
grep -q "path contains the client ID" <<<"$out" || {
  echo "check-paid-build: the build failed for another reason:" >&2
  echo "$out" | tail -20 >&2
  exit 1
}

echo "check-paid-build: a build without the paid client"
env -u PAID_GOOGLE_CLIENT_FILE PAID_CLIENT_EXPECTED=absent cargo test -p mail-core --lib auth::

echo "check-paid-build: passed"
