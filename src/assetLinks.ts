import { androidAssetLinks } from '../website/assetLinks.mjs';

/** The invite host and public coach-approval site serve the same certificate statements. */
export function assetLinksResponse(setting: string | undefined): Response | null {
  const body = androidAssetLinks(setting);
  return body === null ? null : new Response(body, {
    status: 200,
    headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=3600' },
  });
}
