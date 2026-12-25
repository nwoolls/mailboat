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
# With the organization, the checkout and the portal set, it also asks Polar
# what the subscription costs and passes that on as PAID_POLAR_MONTHLY_PRICE
# and PAID_POLAR_YEARLY_PRICE, so a price is changed only on Polar.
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
  if ! echo "channel=$channel" >>"${GITHUB_OUTPUT:?missing}"; then
    echo "paid client: couldn't write the step's outputs" >&2
    return 1
  fi
  echo "paid client: the $channel channel's client"
  paid_polar_pick "$channel"
}

paid_polar_pick() {
  local prefix=""
  [[ "$1" == "beta" ]] && prefix="BETA_"
  # One word on one line: anything else could add other variables to the
  # build's environment. Every value is checked before any is written.
  local word='^[A-Za-z0-9._:/@?=&%+~-]+$'
  local name from value lines="" set=""
  for name in PAID_POLAR_ORGANIZATION PAID_POLAR_API PAID_POLAR_CHECKOUT PAID_POLAR_PORTAL; do
    from="$prefix$name"
    value="${!from:-}"
    if [[ -z "$value" ]]; then
      echo "polar: $name not set for the $1 channel"
      continue
    fi
    if [[ ! "$value" =~ $word ]]; then
      echo "polar: $from isn't one word (letters, digits, and what an address uses)" >&2
      return 1
    fi
    lines+="$name=$value"$'\n'
    set+=" $name"
  done
  [[ -z "$lines" ]] && return 0
  if [[ "$set " == *" PAID_POLAR_ORGANIZATION "* && "$set " == *" PAID_POLAR_CHECKOUT "* &&
    "$set " == *" PAID_POLAR_PORTAL "* ]]; then
    local organization="${prefix}PAID_POLAR_ORGANIZATION" api="${prefix}PAID_POLAR_API"
    local portal="${prefix}PAID_POLAR_PORTAL" prices
    prices=$(paid_polar_prices "${!organization}" "${!api:-https://api.polar.sh}" "${!portal}") ||
      return 1
    lines+="$prices"$'\n'
    set+=" PAID_POLAR_MONTHLY_PRICE PAID_POLAR_YEARLY_PRICE"
  fi
  if ! printf '%s' "$lines" >>"${GITHUB_ENV:?missing}"; then
    echo "polar: couldn't pass the store to the build" >&2
    return 1
  fi
  for name in $set; do echo "polar: $name set for the $1 channel"; done
}

# The store's monthly and yearly price, as the build takes them, from Polar's
# public customer portal API (no token). The build stops if Polar can't be
# reached or doesn't have exactly one of each, rather than show none or guess.
paid_polar_prices() {
  local organization="$1" api="$2" portal="$3" reply prices
  if [[ ! "$portal" =~ ^https://[^/]+/([A-Za-z0-9_-]+)/portal/?$ ]]; then
    echo "polar: the portal's address doesn't name the store (https://…/<store>/portal)" >&2
    return 1
  fi
  local address="$api/v1/customer-portal/organizations/${BASH_REMATCH[1]}"
  # Into a file, which curl empties before each retry: on its output, a
  # failed try's part of an answer would stay ahead of the whole one. This
  # runs in a subshell of its own, so the trap is too.
  reply=$(mktemp) || return 1
  # shellcheck disable=SC2064 # the path is fixed now, on purpose
  trap "rm -f '$reply'" EXIT
  if ! curl -fsS --proto '=https' --max-time 30 --retry 5 --retry-all-errors \
    -o "$reply" "$address"; then
    echo "polar: couldn't ask Polar for the price" >&2
    return 1
  fi
  # shellcheck disable=SC2016 # $organization and $every are jq's
  if ! prices=$(jq -ser --arg organization "$organization" '
    def price($every):
      [.products[]
        | select(.visibility == "public" and (.is_archived | not))
        | select(.recurring_interval == $every and (.recurring_interval_count // 1) == 1)
        | .prices[]
        | select(.amount_type == "fixed" and .price_currency == "usd" and (.is_archived | not))
        | .price_amount]
      | if length == 1 then .[0] else error("not one price a \($every) in US dollars") end
      | if type == "number" and . == floor and . > 0 and . < 100000000 then .
        else error("the price a \($every) isn'"'"'t a number of cents") end
      | if . % 100 == 0 then "\(. / 100)"
        else "\(. / 100 | floor).\(. % 100 + 100 | tostring[1:])" end;
    if length == 1 then .[0] else error("not one answer") end
    | if .organization.id != $organization then error("the portal is another store'"'"'s") else . end
    | "PAID_POLAR_MONTHLY_PRICE=\(price("month"))\nPAID_POLAR_YEARLY_PRICE=\(price("year"))"
  ' "$reply"); then
    echo "polar: couldn't read the price from Polar's answer" >&2
    return 1
  fi
  printf '%s' "$prices"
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
