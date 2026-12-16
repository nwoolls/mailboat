# For the release workflow (.github/workflows/release.yml): sourced by each
# build step, just before the build, to pick which paid Google client the
# build carries (docs/PAID.md). Not run on its own.
#
# A stable version tag (v1.0.0) gets the stable client (STABLE_PAID_*). Any
# other run (a beta tag such as v1.0.0-beta.1, or a build started by hand)
# gets the beta client (BETA_PAID_*), so the stable secret goes only into stable
# releases. A pair that isn't set leaves the build without a paid client: it
# never falls back to the other pair. Exports PAID_GOOGLE_CLIENT_ID and
# PAID_GOOGLE_CLIENT_SECRET for crates/core/build.rs, unsets the four inputs,
# and prints which client was picked, never a value.

if [[ "${GITHUB_REF_TYPE:-}" == "tag" && "${GITHUB_REF_NAME:-}" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  paid_channel="stable"
  export PAID_GOOGLE_CLIENT_ID="${STABLE_PAID_GOOGLE_CLIENT_ID:-}"
  export PAID_GOOGLE_CLIENT_SECRET="${STABLE_PAID_GOOGLE_CLIENT_SECRET:-}"
else
  paid_channel="beta"
  export PAID_GOOGLE_CLIENT_ID="${BETA_PAID_GOOGLE_CLIENT_ID:-}"
  export PAID_GOOGLE_CLIENT_SECRET="${BETA_PAID_GOOGLE_CLIENT_SECRET:-}"
fi
unset STABLE_PAID_GOOGLE_CLIENT_ID STABLE_PAID_GOOGLE_CLIENT_SECRET \
  BETA_PAID_GOOGLE_CLIENT_ID BETA_PAID_GOOGLE_CLIENT_SECRET

if [[ -n "$PAID_GOOGLE_CLIENT_ID" && -n "$PAID_GOOGLE_CLIENT_SECRET" ]]; then
  echo "paid client: the $paid_channel client"
elif [[ -z "$PAID_GOOGLE_CLIENT_ID" && -z "$PAID_GOOGLE_CLIENT_SECRET" ]]; then
  echo "paid client: none (the $paid_channel secrets aren't set; free route only)"
else
  echo "paid client: only one of the $paid_channel ID and secret is set" >&2
  return 1
fi
unset paid_channel
