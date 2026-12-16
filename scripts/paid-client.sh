#!/usr/bin/env bash
# For the release workflow (.github/workflows/release.yml): which paid Google
# client a build carries (docs/PAID.md), in two steps.
#
# `scripts/paid-client.sh pick`, in a step of its own with no secrets, writes
# `channel=stable` or `channel=beta` to the step's outputs. Only a pushed
# stable version tag (v1.0.0) is stable; every other run is beta: a beta tag
# (v1.0.0-beta.1), and any run started by hand, even on a stable tag. The
# build step then maps only that channel's secret, Google's downloaded client
# JSON, into PAID_CLIENT_JSON.
#
# `source scripts/paid-client.sh write`, in the build step just before the
# build, writes PAID_CLIENT_JSON to a file only this user can read, points
# PAID_GOOGLE_CLIENT_FILE at it for crates/core/build.rs, unsets
# PAID_CLIENT_JSON, and deletes the file when the step ends. With no secret
# for the channel, the build has no paid client and offers only the free
# route. It prints which client the build carries, never a value.

paid_client_pick() {
  local channel="beta"
  if [[ "${GITHUB_EVENT_NAME:-}" == "push" && "${GITHUB_REF_TYPE:-}" == "tag" &&
    "${GITHUB_REF_NAME:-}" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    channel="stable"
  fi
  echo "channel=$channel" >>"${GITHUB_OUTPUT:?missing}"
  echo "paid client: the $channel channel's client"
}

paid_client_write() {
  if [[ -z "${PAID_CLIENT_JSON:-}" ]]; then
    unset PAID_CLIENT_JSON PAID_GOOGLE_CLIENT_FILE
    echo "paid client: none (no secret for this channel; free route only)"
    return 0
  fi
  local file="${RUNNER_TEMP:?missing}/paid-client.json"
  (umask 077 && printf '%s' "$PAID_CLIENT_JSON" >"$file")
  unset PAID_CLIENT_JSON
  export PAID_GOOGLE_CLIENT_FILE="$file"
  # shellcheck disable=SC2064 # the path is fixed now, on purpose
  trap "rm -f '$file'" EXIT
  echo "paid client: carried (from this channel's secret)"
}

case "${1:-}" in
  pick) paid_client_pick ;;
  write) paid_client_write ;;
  *)
    echo "usage: scripts/paid-client.sh pick | source scripts/paid-client.sh write" >&2
    exit 2
    ;;
esac
