#!/usr/bin/env bash
# Rebuilds the extension from paperwall-source.zip, following BUILD.md, and
# compares the result with dist-firefox/. AMO reviewers do the same and reject
# a version when the two differ. Run after build and pack.
set -euo pipefail

EXT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK_DIR="$(mktemp -d)"
trap 'rm -rf "$WORK_DIR"' EXIT

unzip -q "$EXT_DIR/releases/paperwall-source.zip" -d "$WORK_DIR"
cd "$WORK_DIR"
npm install --ignore-scripts --no-audit --no-fund
npm run build --workspace=@paperwall/extension

diff -r packages/extension/dist-firefox "$EXT_DIR/dist-firefox"
echo "The source archive rebuilds the same Firefox extension."
