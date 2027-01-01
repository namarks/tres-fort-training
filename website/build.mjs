import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { androidAssetLinks } from './assetLinks.mjs';
import { buddyPage } from './buddy.mjs';
import { connectPage } from './connect.mjs';
import { homePage } from './home.mjs';
import { PRIVACY_HTML } from './privacy.mjs';
import { termsPage } from './terms.mjs';

const root = new URL('./', import.meta.url);
export async function buildWebsite(dist, androidCertificates) {
  await rm(dist, { recursive: true, force: true });
  await mkdir(dist, { recursive: true });
  await cp(new URL('public/', root), dist, { recursive: true });
  for (const name of ['today', 'runner', 'workouts']) await readFile(new URL(`public/assets/${name}.png`, root));
  await writeFile(new URL('index.html', dist), homePage());
  await mkdir(new URL('privacy/', dist), { recursive: true });
  await writeFile(new URL('privacy/index.html', dist), PRIVACY_HTML);
  await mkdir(new URL('connect/', dist), { recursive: true });
  await writeFile(new URL('connect/index.html', dist), connectPage());
  await mkdir(new URL('terms/', dist), { recursive: true });
  await writeFile(new URL('terms/index.html', dist), termsPage());
  await mkdir(new URL('buddy/', dist), { recursive: true });
  await writeFile(new URL('buddy/index.html', dist), buddyPage());
  const association = androidAssetLinks(androidCertificates);
  if (association) await writeFile(new URL('.well-known/assetlinks.json', dist), association);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const dist = new URL('dist/', root);
  await buildWebsite(dist, process.env.ANDROID_CERT_SHA256);
  console.log(`Built Très Fort website: ${fileURLToPath(dist)}`);
}
