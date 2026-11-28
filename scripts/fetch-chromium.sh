#!/bin/bash
# Download the @sparticuz/chromium Lambda layer zip once, verify its checksum,
# and place it where terraform/chromium.tf expects it. Run before `terraform apply`.
#
# To upgrade Chromium, keep these in sync:
#   - CHROMIUM_VERSION / CHROMIUM_SHA256 below
#   - chromium_version in terraform/variables.tf
#   - @sparticuz/chromium, puppeteer-core and puppeteer in lambda/package.json
#     (puppeteer-core must target the same Chrome major: https://pptr.dev/supported-browsers)

set -euo pipefail

CHROMIUM_VERSION="158.0.0"
# x64 matches the Lambda's default x86_64 architecture
CHROMIUM_ARCH="x64"
CHROMIUM_SHA256="c20d4316c6faf84e3e75e0e10af1a03a3f715b277a51e9ac45f6257eed6458f2"

# Override to fetch from a mirror (e.g. a release in your own fork)
CHROMIUM_BASE_URL="${CHROMIUM_BASE_URL:-https://github.com/Sparticuz/chromium/releases/download}"

SCRIPT_DIR="$( cd "$( dirname "${BASH_SOURCE[0]}" )" &> /dev/null && pwd )"
DEST_DIR="$SCRIPT_DIR/../terraform/chromium"
FILENAME="chromium-v${CHROMIUM_VERSION}-layer.${CHROMIUM_ARCH}.zip"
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
