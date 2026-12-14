#!/usr/bin/env node
// Puts each App Store screenshot under its caption, on the app's navy, at
// the capture's own size, so the framed set still passes Apple's size check.
//
//   node scripts/frame-app-store-screenshots.mjs <capture-dir> <new-output-dir>
//
// <capture-dir> is what scripts/capture-app-store-screenshots.sh wrote: its
// PNGs and manifest.json. Captions come from ios/fastlane/screenshot-captions.json
// (owner-approved wording). Nothing is uploaded; the output directory must
// not exist yet, so earlier sets are never overwritten.
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { execFileSync, execSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readPalette } from '../design/mock-kit/tokens.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [captureDir, outputDir] = process.argv.slice(2).map((p) => p && path.resolve(p));
if (!captureDir || !outputDir || process.argv.length !== 4) {
  console.error('Usage: frame-app-store-screenshots.mjs <capture-dir> <new-output-dir>');
  process.exit(2);
}
if (existsSync(outputDir)) {
  console.error(`${outputDir} exists; choose a new directory.`);
  process.exit(2);
}

const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const manifest = JSON.parse(readFileSync(path.join(captureDir, 'manifest.json'), 'utf8'));
const captions = JSON.parse(readFileSync(path.join(repo, 'ios/fastlane/screenshot-captions.json'), 'utf8'));
const { light } = readPalette();
const names = Object.keys(manifest.image_dimensions ?? {}).sort();
if (names.length === 0) throw new Error('The capture manifest lists no images');

// Every image must be the one the capture recorded, and have a caption.
const images = names.map((name) => {
  const data = readFileSync(path.join(captureDir, name));
  if (sha256(data) !== manifest.images?.[name]) throw new Error(`${name} differs from the capture manifest`);
  const caption = captions[name.replace(/\.png$/, '')];
  if (!caption) throw new Error(`No caption for ${name} in ios/fastlane/screenshot-captions.json`);
  const [width, height] = manifest.image_dimensions[name];
  return { name, data, caption, width, height };
});

function loadPlaywright() {
  const require = createRequire(import.meta.url);
  try { return require('playwright'); } catch {}
  const globalRoot = execSync('npm root -g').toString().trim();
  return createRequire(path.join(globalRoot, 'noop.js'))('playwright');
}

const escape = (text) => text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// Proportions of the mock board the owner picked from (300 × 652 per phone
// frame), scaled to the capture's size. The screenshot runs off the bottom
// edge, as on the board.
function page({ data, caption, width, height }) {
  const k = Math.min(width, height * 0.46) / 300;
  const top = 132 * k;
  const shotWidth = Math.min(width - 56 * k, (height - top + 40 * k) * width / height);
  return `<!doctype html><html><head><meta charset="utf-8"><style>
  html, body { margin: 0; width: ${width}px; height: ${height}px; overflow: hidden; background: ${light.hero}; }
  .cap { position: absolute; left: ${24 * k}px; right: ${24 * k}px; top: ${30 * k}px;
    color: #ffffff; font: 700 ${25 * k}px/1.15 -apple-system, "SF Pro Display", "Helvetica Neue", Arial, sans-serif;
    letter-spacing: ${-0.2 * k}px; text-align: center; }
  .shot { position: absolute; top: ${top}px; left: ${(width - shotWidth) / 2}px; width: ${shotWidth}px;
    border-radius: ${26 * k}px; overflow: hidden; box-shadow: 0 0 0 ${6 * k}px ${light.heroRaised}; }
  .shot img { display: block; width: 100%; }
  </style></head><body><div class="cap">${escape(caption)}</div>
  <div class="shot"><img src="data:image/png;base64,${data.toString('base64')}"></div></body></html>`;
}

const { chromium } = loadPlaywright();
const browser = await chromium.launch({ headless: true })
  .catch(() => chromium.launch({ headless: true, executablePath: '/opt/pw-browsers/chromium' }));
const framed = {};
try {
  mkdirSync(outputDir);
  for (const image of images) {
    const tab = await browser.newPage({ viewport: { width: image.width, height: image.height }, deviceScaleFactor: 1 });
    await tab.setContent(page(image), { waitUntil: 'load' });
    await tab.evaluate(() => document.fonts.ready);
    const png = await tab.screenshot({ type: 'png', clip: { x: 0, y: 0, width: image.width, height: image.height } });
    await tab.close();
    const file = path.join(outputDir, image.name);
    writeFileSync(file, png);
    // Same opaque RGB size check the capture used.
    execFileSync('python3', ['-B', '-c',
      'import sys; sys.path.insert(0, sys.argv[1]); from app_store_assets import validate_png; '
      + 'validate_png(open(sys.argv[2], "rb").read(), (int(sys.argv[3]), int(sys.argv[4])))',
      path.join(repo, 'scripts'), file, String(image.width), String(image.height)], { stdio: 'inherit' });
    framed[image.name] = { caption: image.caption, sha256: sha256(png), capture_sha256: manifest.images[image.name] };
  }
} finally {
  await browser.close();
}
writeFileSync(path.join(outputDir, 'manifest.json'), JSON.stringify({
  framed_at: new Date().toISOString(),
  capture: { source_head: manifest.source_head, device_family: manifest.device_family, captured_at: manifest.captured_at },
  captions_file: 'ios/fastlane/screenshot-captions.json',
  images: framed,
  status: 'Draft assets. Visually review before publication.',
}, null, 2) + '\n');
console.log(`Framed ${images.length} ${manifest.device_family} screenshots in ${outputDir}`);
