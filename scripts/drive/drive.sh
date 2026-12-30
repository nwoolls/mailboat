#!/bin/bash
# Builds drive.swift when it changed, then runs it. See the top of that file.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
out="$here/../../target/drive"
mkdir -p "$out"
if [ ! -x "$out/drive" ] || [ "$here/drive.swift" -nt "$out/drive" ]; then
  swiftc -O "$here/drive.swift" -o "$out/drive"
fi
exec "$out/drive" "$@"
