// Shared by the static coach-approval host and the invite API Worker.
export function androidAssetLinks(setting) {
  const fingerprints = (setting ?? '').split(',').map(part => part.trim().toUpperCase()).filter(Boolean);
  if (!fingerprints.length || !fingerprints.every(part => /^(?:[0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(part))) return null;
  return JSON.stringify([{
    relation: ['delegate_permission/common.handle_all_urls'],
    target: {
      namespace: 'android_app',
      package_name: 'com.nmarkspdx.tresfort',
      sha256_cert_fingerprints: fingerprints,
    },
  }]);
}
