#!/usr/bin/env bash
# Build and sign one local Play upload bundle. Signing inputs stay outside Gradle.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
: "${GOOGLE_WEB_CLIENT_ID:?Set the registered server OAuth client ID}"
: "${TF_VERSION_CODE:?Set an unused positive Play version code}"
: "${TF_VERSION_NAME:?Set the public version name}"
: "${TF_UPLOAD_KEYSTORE:?Set the absolute path to the upload keystore}"
: "${TF_UPLOAD_ALIAS:?Set the upload key alias}"
: "${TF_STORE_PASSWORD:?Set the keystore password in the environment}"
: "${TF_KEY_PASSWORD:?Set the key password in the environment}"
[[ "$TF_UPLOAD_KEYSTORE" = /* && -f "$TF_UPLOAD_KEYSTORE" ]] || {
    echo 'TF_UPLOAD_KEYSTORE must be an existing absolute file path.' >&2
    exit 1
}
command -v jarsigner >/dev/null
command -v keytool >/dev/null
# Require a keystore entry usable for signing before doing a release build.
keytool -list -keystore "$TF_UPLOAD_KEYSTORE" -storepass:env TF_STORE_PASSWORD \
    -alias "$TF_UPLOAD_ALIAS" >/dev/null

output=app/build/outputs/bundle/release
destination="$output/tres-fort-${TF_VERSION_CODE}-signed.aab"
staging=$(mktemp -d "${TMPDIR:-/tmp}/tres-fort-release.XXXXXXXX")
mkdir -p "$output"
signed_tmp=$(mktemp "$output/.release-XXXXXXXX")
trap 'rm -rf "$staging"; rm -f "$signed_tmp"' EXIT
build_args=(":app:bundleRelease" "-PGOOGLE_WEB_CLIENT_ID=$GOOGLE_WEB_CLIENT_ID"
    "-PTF_VERSION_CODE=$TF_VERSION_CODE" "-PTF_VERSION_NAME=$TF_VERSION_NAME")
if [[ -n "${TF_GARMIN_CONNECT_TILE:-}" ]]; then
    python3 - "$TF_GARMIN_CONNECT_TILE" <<'PYTHON'
from pathlib import Path
import struct
import sys

path = Path(sys.argv[1])
with path.open("rb") as source:
    header = source.read(24)
if len(header) != 24 or header[:8] != b"\x89PNG\r\n\x1a\n" or header[12:16] != b"IHDR" or struct.unpack(">II", header[16:24]) != (90, 90):
    sys.exit("TF_GARMIN_CONNECT_TILE must be the unmodified, licensed 90 × 90 PNG.")
PYTHON
    mkdir -p "$staging/res/drawable-nodpi"
    cp "$TF_GARMIN_CONNECT_TILE" "$staging/res/drawable-nodpi/garmin_connection_art.png"
    build_args+=("-PTF_RELEASE_RES=$staging/res")
fi
# Keep the keystore and both passwords outside Gradle and its daemon.
env -u TF_UPLOAD_KEYSTORE -u TF_UPLOAD_ALIAS -u TF_STORE_PASSWORD -u TF_KEY_PASSWORD \
    ./gradlew --no-daemon "${build_args[@]}"
jarsigner -keystore "$TF_UPLOAD_KEYSTORE" -storepass:env TF_STORE_PASSWORD \
    -keypass:env TF_KEY_PASSWORD -signedjar "$signed_tmp" \
    "$output/app-release.aab" "$TF_UPLOAD_ALIAS"
jarsigner -verify -strict -keystore "$TF_UPLOAD_KEYSTORE" -storepass:env TF_STORE_PASSWORD \
    "$signed_tmp" "$TF_UPLOAD_ALIAS"
mv "$signed_tmp" "$destination"
echo 'Upload certificate SHA-256:'
keytool -exportcert -keystore "$TF_UPLOAD_KEYSTORE" -storepass:env TF_STORE_PASSWORD \
    -alias "$TF_UPLOAD_ALIAS" | openssl dgst -sha256
openssl dgst -sha256 "$destination"
