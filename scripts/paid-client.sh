#!/usr/bin/env bash
# For the release workflow (.github/workflows/release.yml): which paid Google
# client a build carries (docs/PAID.md), in two steps.
#
# `scripts/paid-client.sh pick`, in a step of its own with no secrets, writes
# `channel=stable` or `channel=beta` to the step's outputs. Only a pushed
# stable version tag (v1.0.0) is stable; every other run is beta: a beta tag
# (v1.0.0-beta.1), and any run started by hand, even on a stable tag. The
# build step then maps only that channel's secret, Google's downloaded client
# JSON, into PAID_CLIENT_JSON. It also passes the channel's Polar store to
# the steps after it (through GITHUB_ENV): PAID_POLAR_ORGANIZATION,
# PAID_POLAR_API, PAID_POLAR_CHECKOUT and PAID_POLAR_PORTAL, from the release
# environment's variables of those names (the stable channel) or with BETA_
# before them (the beta channel). They're variables, not secrets: an
# organization ID and two public pages. One left unset stays out; without an
# organization, the build checks no license and never uses the paid client.
#
# `source scripts/paid-client.sh write`, at the start of the build step,
# writes PAID_CLIENT_JSON to a new file only this user can read, points
# PAID_GOOGLE_CLIENT_FILE at it for crates/core/build.rs, unsets
# PAID_CLIENT_JSON, and deletes the file when the step ends (its EXIT trap,
# so the step must not have one of its own). With no secret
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
  paid_polar_pick "$channel"
}

paid_polar_pick() {
  local prefix=""
  [[ "$1" == "beta" ]] && prefix="BETA_"
  local name from value
  for name in PAID_POLAR_ORGANIZATION PAID_POLAR_API PAID_POLAR_CHECKOUT PAID_POLAR_PORTAL; do
    from="$prefix$name"
    value="${!from:-}"
    if [[ -z "$value" ]]; then
      echo "polar: $name not set for the $1 channel"
      continue
    fi
    # One word on one line: anything else could add other variables to the
    # build's environment.
    local word='^[A-Za-z0-9._:/@?=&%+~-]+$'
    if [[ ! "$value" =~ $word ]]; then
      echo "polar: $from isn't one word (letters, digits, and what an address uses)" >&2
      return 1
    fi
    echo "$name=$value" >>"${GITHUB_ENV:?missing}"
    echo "polar: $name set for the $1 channel"
  done
}

paid_client_write() {
  if [[ -z "${PAID_CLIENT_JSON:-}" ]]; then
    unset PAID_CLIENT_JSON PAID_GOOGLE_CLIENT_FILE
    echo "paid client: none (no secret for this channel; free route only)"
    return 0
  fi
  # The cleanup below is the step's EXIT trap; don't replace one already set.
  if [[ -n "$(trap -p EXIT)" ]]; then
    echo "paid client: the step already has an EXIT trap; source this first" >&2
    return 1
  fi
  # A new file of its own, created readable only by this user.
  local file
  file=$(mktemp "${RUNNER_TEMP:?missing}/paid-client.XXXXXX")
  # shellcheck disable=SC2064 # the path is fixed now, on purpose
  trap "rm -f '$file'" EXIT
  printf '%s' "$PAID_CLIENT_JSON" >"$file"
  unset PAID_CLIENT_JSON
  export PAID_GOOGLE_CLIENT_FILE="$file"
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
