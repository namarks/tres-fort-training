// Digital Asset Links for the Android app (docs/plans/android-app P1).
//
// Android opens https://<host>/join/* invites and the sign-in handoff
// (https://app.tresfort.app/android/signed-in) in the app only when the
// host serves /.well-known/assetlinks.json naming the package and the
// SHA-256 fingerprints of the certificates that sign it (the upload key and,
// once on Google Play, Play's app signing key). Fingerprints are public;
// they come from the non-secret ANDROID_CERT_SHA256 setting, and while it
// is unset no file is served. Pure: shared by the API Worker and the web
// gateway.

/** The Android application id, the same as the iOS bundle id. */
export const ANDROID_PACKAGE = 'com.nmarkspdx.tresfort';

const FINGERPRINT = /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/;

/** The fingerprints in a comma-separated setting, or [] if any is malformed. */
export function androidCertFingerprints(value: string | undefined): string[] {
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
