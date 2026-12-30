#!/usr/bin/env bash
# For the release workflow (.github/workflows/release.yml): which paid Google
# client a build carries (docs/PAID.md), in two steps.
#
# `scripts/paid-client.sh pick`, in a step of its own with no secrets, writes
# `channel=stable` or `channel=beta` to the step's outputs. Only a pushed
# stable version tag (v1.0.0) is stable; every other run is beta: a beta tag
# (v1.0.0-beta.1), and any run started by hand, even on a stable tag. The
# build step then maps only that channel's secret, Google's downloaded client
# JSON, into PAID_CLIENT_JSON. It also passes the channel's store (Freemius)
# to the steps after it (through GITHUB_ENV): PAID_STORE_PRODUCT,
# PAID_STORE_CHECKOUT and PAID_STORE_PORTAL, from the release environment's
# variables of those names (the stable channel) or with BETA_ before them (the
# beta channel). They're variables, not secrets: a product ID and two public
# pages. One left unset stays out; without a product, the build checks no
# license and never uses the paid client. With the product and the checkout
# set, it also reads what the subscription costs from the checkout page and
# passes that on as PAID_STORE_MONTHLY_PRICE and PAID_STORE_YEARLY_PRICE, so a
# price is changed only on Freemius.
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
  paid_store_pick "$channel"
}

paid_store_pick() {
  local prefix=""
  [[ "$1" == "beta" ]] && prefix="BETA_"
  # One word on one line: anything else could add other variables to the
  # build's environment. Every value is checked before any is written.
  local word='^[A-Za-z0-9._:/@?=&%+~-]+$'
  local name from value lines="" set=""
  for name in PAID_STORE_PRODUCT PAID_STORE_CHECKOUT PAID_STORE_PORTAL; do
    from="$prefix$name"
    value="${!from:-}"
    if [[ -z "$value" ]]; then
      echo "store: $name not set for the $1 channel"
      continue
    fi
    if [[ ! "$value" =~ $word ]]; then
      echo "store: $from isn't one word (letters, digits, and what an address uses)" >&2
      return 1
    fi
    lines+="$name=$value"$'\n'
    set+=" $name"
  done
  [[ -z "$lines" ]] && return 0
  if [[ "$set " == *" PAID_STORE_PRODUCT "* && "$set " == *" PAID_STORE_CHECKOUT "* ]]; then
    local product="${prefix}PAID_STORE_PRODUCT" checkout="${prefix}PAID_STORE_CHECKOUT" prices
    prices=$(paid_store_prices "${!product}" "${!checkout}") || return 1
    lines+="$prices"$'\n'
    set+=" PAID_STORE_MONTHLY_PRICE PAID_STORE_YEARLY_PRICE"
  fi
  if ! printf '%s' "$lines" >>"${GITHUB_ENV:?missing}"; then
    echo "store: couldn't pass the store to the build" >&2
    return 1
  fi
  for name in $set; do echo "store: $name set for the $1 channel"; done
}

# The plan's monthly and yearly price, as the build takes them, from the
# checkout page people are sent to. Freemius's API gives prices only to a
# secret token; the page is public, and carries them as JSON in an attribute
# (`context.pricing = {…}`). That isn't documented, so the build stops if the
# page can't be read or doesn't have exactly one price of each kind in US
# dollars, rather than show none or guess.
paid_store_prices() {
  local product="$1" checkout="$2" page plan prices
  if [[ ! "$checkout" =~ ^https://checkout\.freemius\.com/(app|product)/([0-9]+)/plan/([0-9]+)/?(\?.*)?$ ||
    "${BASH_REMATCH[2]}" != "$product" ]]; then
    echo "store: the checkout isn't a page for this product's plan (https://checkout.freemius.com/app/<product>/plan/<plan>/)" >&2
    return 1
  fi
  plan="${BASH_REMATCH[3]}"
  if [[ "$checkout" == *sandbox=* ]]; then
    echo "store: the checkout is the sandbox's" >&2
    return 1
  fi
  # Into a file, which curl empties before each retry: on its output, a
  # failed try's part of an answer would stay ahead of the whole one. This
  # runs in a subshell of its own, so the trap is too.
  page=$(mktemp) || return 1
  # shellcheck disable=SC2064 # the path is fixed now, on purpose
  trap "rm -f '$page'" EXIT
  if ! curl -fsS --proto '=https' --max-time 30 --retry 5 --retry-all-errors \
    -o "$page" "$checkout"; then
    echo "store: couldn't open the checkout page for the price" >&2
    return 1
  fi
  # shellcheck disable=SC2016 # $name and the rest are jq's
  if ! prices=$(jq -Rser --arg plan "$plan" '
    def one($name): [match("context\\." + $name + " = ([^\"]*)\""; "g").captures[0].string]
      | if length == 1 then .[0] else error("not one \($name) on the page") end;
    def price($every):
      if type == "number" and . > 0 and . < 1000000 then . * 100
      else error("no price \($every)") end
      | if (. - round | fabs) < 0.000001 then round
        else error("the price \($every) isn'"'"'t a number of cents") end
      | if . % 100 == 0 then "\(. / 100)"
        else "\(. / 100 | floor).\(. % 100 + 100 | tostring[1:])" end;
    one("currency") as $currency
    | if $currency == "'"'"'usd'"'"'" then . else error("the price isn'"'"'t in US dollars") end
    | one("pricing") | gsub("&quot;"; "\"") | fromjson
    | if "\(.plan_id)" == $plan then . else error("the price is another plan'"'"'s") end
    | "PAID_STORE_MONTHLY_PRICE=\(.monthly_price | price("a month"))\nPAID_STORE_YEARLY_PRICE=\(.annual_price | price("a year"))"
  ' "$page"); then
    echo "store: couldn't read the price from the checkout page" >&2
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
