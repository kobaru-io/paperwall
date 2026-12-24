#!/usr/bin/env bash
# Uploads a packaged extension to the Chrome Web Store and submits it for
# review. Chrome publishes it on its own once the review passes.
#
# Usage: publish-chrome.sh <zip> <version>
# Env:   CWS_ACCESS_TOKEN  OAuth token with the chromewebstore scope
#        CWS_PUBLISHER_ID  publisher ID from the developer dashboard
#        CWS_ITEM_ID       extension ID
#        CWS_POLL_SECONDS  wait between upload checks (default: 5)
#        CWS_API_URL       API base URL, replaced in tests
#
# Safe to run again: a version already submitted or published is left alone.
# API: https://developer.chrome.com/docs/webstore/using-api
set -euo pipefail

ZIP="${1:?usage: publish-chrome.sh <zip> <version>}"
VERSION="${2:?usage: publish-chrome.sh <zip> <version>}"
: "${CWS_ACCESS_TOKEN:?}" "${CWS_PUBLISHER_ID:?}" "${CWS_ITEM_ID:?}"
POLL_SECONDS="${CWS_POLL_SECONDS:-5}"

API="${CWS_API_URL:-https://chromewebstore.googleapis.com}"
ITEM="publishers/$CWS_PUBLISHER_ID/items/$CWS_ITEM_ID"

fail() {
  echo "::error::$1"
  exit 1
}

# request <method> <url> [curl args...]: prints the body, fails on HTTP errors
# and on interrupted responses.
request() {
  local method="$1" url="$2" response status
  shift 2
  # The token goes through stdin so it never shows up in the process list.
  response="$(curl -sS --max-time 300 -X "$method" -w '\n%{http_code}' \
    -H @- "$@" "$url" <<<"Authorization: Bearer $CWS_ACCESS_TOKEN")" || return 1
  status="${response##*$'\n'}"
  response="${response%$'\n'*}"
  if [[ "$status" != 2* ]]; then
    echo "$method $url returned HTTP $status: $response" >&2
    return 1
  fi
  printf '%s' "$response"
}

fetch_status() {
  request GET "$API/v2/$ITEM:fetchStatus"
}

# revision_has_version <status json> <revision field>
revision_has_version() {
  jq -e --arg field "$2" --arg version "$VERSION" \
    'any(.[$field].distributionChannels[]?; .crxVersion == $version)' \
    <<<"$1" >/dev/null
}

# -- Current state ---

status="$(fetch_status)"
# An empty answer must not read as "nothing submitted".
jq -e 'type == "object"' <<<"$status" >/dev/null ||
  fail "Unreadable status response: ${status:-empty}"
submitted_state="$(jq -r '.submittedItemRevisionStatus.state // empty' <<<"$status")"

if revision_has_version "$status" publishedItemRevisionStatus; then
  echo "Version $VERSION is already published on the Chrome Web Store."
  exit 0
fi

if [[ "$submitted_state" == PENDING_REVIEW || "$submitted_state" == STAGED ]]; then
  if revision_has_version "$status" submittedItemRevisionStatus; then
    echo "Version $VERSION is already submitted ($submitted_state)."
    [[ "$submitted_state" != STAGED ]] ||
      echo "::warning::Version $VERSION is approved but staged. Publish it in the developer dashboard."
    exit 0
  fi
  fail "Another version is waiting on the Chrome Web Store ($submitted_state). Wait for it or cancel it in the developer dashboard, then run this job again."
fi

# -- Upload ---

upload="$(request POST "$API/upload/v2/$ITEM:upload" \
  -H 'Content-Type: application/zip' --data-binary "@$ZIP")"
upload_state="$(jq -r '.uploadState // empty' <<<"$upload")"

for ((attempt = 0; attempt < 60; attempt++)); do
  # The API reference names this state both ways.
  [[ "$upload_state" == IN_PROGRESS || "$upload_state" == UPLOAD_IN_PROGRESS ]] || break
  sleep "$POLL_SECONDS"
  upload="$(fetch_status)"
  upload_state="$(jq -r '.lastAsyncUploadState // empty' <<<"$upload")"
done

[[ "$upload_state" == SUCCEEDED ]] ||
  fail "Upload did not succeed (state: ${upload_state:-none}). Response: $upload"
echo "Uploaded version $VERSION."

# -- Submit for review ---

publish="$(request POST "$API/v2/$ITEM:publish" \
  -H 'Content-Type: application/json' --data '{"publishType":"DEFAULT_PUBLISH"}')"
jq -r '.warningInfo.warnings[]? | "::warning::Chrome Web Store: \(.reason): \(.description)"' <<<"$publish"

state="$(jq -r '.state // empty' <<<"$publish")"
case "$state" in
  PENDING_REVIEW | PUBLISHED | PUBLISHED_TO_TESTERS)
    echo "Submitted version $VERSION to the Chrome Web Store ($state)."
    ;;
  *)
    fail "Unexpected state after publish (${state:-none}). Response: $publish"
    ;;
esac
