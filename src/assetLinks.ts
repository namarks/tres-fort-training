// The invite host publishes these Digital Asset Links so a verified Android
// app can open /join/* links. Signing certificate fingerprints are public.

/** The Android application id, the same as the iOS bundle id. */
const ANDROID_PACKAGE = 'com.nmarkspdx.tresfort';

const FINGERPRINT = /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/;

/** The fingerprints in a comma-separated setting, or [] if any is malformed. */
function androidCertFingerprints(value: string | undefined): string[] {
  const fingerprints = (value ?? '')
    .split(',')
    .map((part) => part.trim().toUpperCase())
    .filter((part) => part.length > 0);
  return fingerprints.every((part) => FINGERPRINT.test(part)) ? fingerprints : [];
}

/** The assetlinks.json response, or null while no fingerprint is set. */
export function assetLinksResponse(setting: string | undefined): Response | null {
  const fingerprints = androidCertFingerprints(setting);
  if (fingerprints.length === 0) return null;
  const body = JSON.stringify([
    {
      relation: ['delegate_permission/common.handle_all_urls'],
      target: { namespace: 'android_app', package_name: ANDROID_PACKAGE, sha256_cert_fingerprints: fingerprints },
    },
  ]);
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=3600' },
  });
}
