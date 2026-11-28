#!/bin/bash
# Download the @sparticuz/chromium Lambda layer zip once, verify its checksum,
# and place it where terraform/chromium.tf expects it. Run before `terraform apply`.
#
# To upgrade Chromium, keep these in sync:
#   - CHROMIUM_VERSION / CHROMIUM_SHA256 below
#   - chromium_version in terraform/variables.tf
#   - @sparticuz/chromium in lambda/package.json
#   - puppeteer-core / puppeteer versions compatible with that Chromium
#     (see https://github.com/Sparticuz/chromium#versioning)

set -euo pipefail

CHROMIUM_VERSION="119.0.2"
CHROMIUM_SHA256="020d1e748c0b7d59303d1ece66fc84edd476a2a8acd72315e108ea46634d4fba"

# Override to fetch from a mirror (e.g. a release in your own fork)
CHROMIUM_BASE_URL="${CHROMIUM_BASE_URL:-https://github.com/Sparticuz/chromium/releases/download}"

SCRIPT_DIR="$( cd "$( dirname "${BASH_SOURCE[0]}" )" &> /dev/null && pwd )"
DEST_DIR="$SCRIPT_DIR/../terraform/chromium"
FILENAME="chromium-v${CHROMIUM_VERSION}-layer.zip"
DEST="$DEST_DIR/$FILENAME"

verify() {
    echo "$CHROMIUM_SHA256  $1" | sha256sum --check --status
}

mkdir -p "$DEST_DIR"

if [ -f "$DEST" ] && verify "$DEST"; then
    echo "✅ $FILENAME already present and verified"
    exit 0
fi

URL="$CHROMIUM_BASE_URL/v${CHROMIUM_VERSION}/$FILENAME"
echo "📥 Downloading $URL"
TMP="$(mktemp "$DEST_DIR/.download.XXXXXX")"
trap 'rm -f "$TMP"' EXIT
curl -fL --retry 3 -o "$TMP" "$URL"

if ! verify "$TMP"; then
    echo "❌ Checksum mismatch for $FILENAME"
    echo "   expected: $CHROMIUM_SHA256"
    echo "   got:      $(sha256sum "$TMP" | cut -d' ' -f1)"
    exit 1
fi

mv "$TMP" "$DEST"
echo "✅ Saved verified $FILENAME to terraform/chromium/"
