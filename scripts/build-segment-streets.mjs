// Refresh the optional, local San Francisco street layer. See web/README.md.
// The input is the public DataSF 3psu-pn9h export, never member activity data.
import { readFile, writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

const rows = JSON.parse(await readFile(process.argv[2], 'utf8'));
assert(rows.length > 10000 && rows.length < 50000, 'Check for a truncated or changed export');
const names = new Map(), areas = new Map(), lines = [];

function index(table, value) {
  if (!table.has(value)) table.set(value, table.size);
  return table.get(value);
}

function street(raw) {
  if (/^UNNAMED\b|\b(?:ON|OFF) RAMP$/.test(raw)) return '';
  return raw.toLowerCase().replace(/\b[a-z]/g, c => c.toUpperCase())
    .replace(/^Mc[a-z]/, s => 'Mc' + s[2].toUpperCase()).replace(/\bUs Hwy\b/, 'US Hwy');
}

for (const { streetname_gc, layer, nhood, line } of rows) {
  // Exclude paper rights of way, parking lots, private roads and freeways.
  if (!/^(STREETS|PARKS)(_|$)/.test(layer)) continue;
  assert(line.type === 'LineString' && line.coordinates.length >= 2);
  const area = nhood.trim().replace(/ +/g, ' ').replace('Presisio', 'Presidio').replace('Pacfic', 'Pacific');
  const points = [];
  // Roughly one metre resolution, relative to a fixed origin.
  for (const [lon, lat] of line.coordinates) {
    assert(lat >= 37.7 && lat <= 37.84 && lon >= -122.52 && lon <= -122.35);
    const y = Math.round((lat - 37.7) * 1e5), x = Math.round((lon + 122.52) * 1e5);
    if (y !== points.at(-2) || x !== points.at(-1)) points.push(y, x);
  }
  if (points.length >= 4) lines.push([index(names, street(streetname_gc)), index(areas, area), ...points]);
}

const output = { names: [...names.keys()], areas: [...areas.keys()], lines };
await writeFile(new URL('../web/public/assets/sf-streets-v1.json', import.meta.url), JSON.stringify(output) + '\n');
console.log(`${lines.length} lines, ${names.size} street labels, ${areas.size} areas`);
