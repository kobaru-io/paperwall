#!/usr/bin/env bash
# Build and deploy one unit to one environment.
#
#   scripts/deploy.sh website <staging|production>
#
# The website is a Worker in the "Kobaru Labs" Cloudflare account, never in
# the Kobaru account. Wrangler auth: CLOUDFLARE_API_TOKEN and
# CLOUDFLARE_ACCOUNT_ID when set (CI), otherwise the local `wrangler login`
# session, which must be logged in to the Labs account.
#
# The npm packages (sdk, agent) and the extension release from their own tags
# in a separate workflow, not from this script.
set -euo pipefail

usage() {
  echo "Usage: $0 website <staging|production>" >&2
  exit 2
}

[[ $# -eq 2 ]] || usage
UNIT="$1"
ENV="$2"
case "$UNIT" in website) ;; *) usage ;; esac
case "$ENV" in staging | production) ;; *) usage ;; esac

ROOT="$(cd "$(dirname "$0")/.." && pwd)"

deploy_website() {
  cd "$ROOT/website"
  # No dependency install script runs; wrangler and OpenNext work without them.
  npm ci --ignore-scripts --no-audit --no-fund
  npx opennextjs-cloudflare build
  npx opennextjs-cloudflare deploy --env "$ENV"
}

case "$UNIT" in
  website) deploy_website ;;
esac
