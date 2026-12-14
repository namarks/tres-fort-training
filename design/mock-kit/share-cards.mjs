#!/usr/bin/env node
// Story share card proposals (9:16, 1080 x 1920) for a run or a day, with
// fictional data, in the app's own tokens and fonts. Not built.
//
//   node design/mock-kit/share-cards.mjs --out /tmp/share             # round 1: four directions
//   node design/mock-kit/share-cards.mjs --round 2 --out /tmp/share2  # round 2: stickers, tidied plan card
//
// Writes one PNG per card and variant, the in-app Share sheet in light and
// dark, and board.png comparing them.
import { writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';
import { readPalette } from './tokens.mjs';
import { icon } from './icons.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../..');
const outArg = process.argv.indexOf('--out');
const out = outArg > 0 ? path.resolve(process.argv[outArg + 1]) : path.join(here, 'out', 'share');
mkdirSync(out, { recursive: true });
const pal = readPalette();
const L = pal.light, D = pal.dark;
const bebas = pathToFileURL(path.join(repo, 'ios/TresFort/Fonts/BebasNeue-Regular.ttf')).href;

// Fictional run (a planned tempo run) and lifting day.
const run = { name: 'Tempo run', date: 'Sat, Dec 13', dist: '5.02', unit: 'mi', time: '38:41', pace: '7:42', hr: '158', climb: '41 ft',
  splits: [['1', '8:12'], ['2', '7:31'], ['3', '7:28'], ['4', '7:35'], ['5', '7:55']] };
const laps = [ // [label, target, actual, seconds, speed 0..1, onTarget]
  ['Warm-up', '1 mi easy', '8:12', 492, .38, true], ['Rep 1', '1 mi @ 7:30', '7:31', 451, .80, true],
  ['Jog', '2 min', '2:00', 120, .25, true], ['Rep 2', '1 mi @ 7:30', '7:28', 448, .83, true],
  ['Jog', '2 min', '2:00', 120, .25, true], ['Rep 3', '1 mi @ 7:30', '7:35', 455, .76, true], ['Cool-down', 'easy', '7:15', 435, .36, true]];

// A loop-ish route, generated, with the first and last 7% trimmed so the
// card never shows where a run starts or ends.
function routePoints(w, h, pad = 18) {
  const pts = [];
  for (let i = 0; i <= 220; i++) {
    const t = i / 220, a = t * Math.PI * 2;
    const r = 1 + .18 * Math.sin(a * 3 + .6) + .08 * Math.sin(a * 7);
    const x = Math.cos(a) * r * (1 + .25 * Math.sin(a * 2)), y = Math.sin(a) * r * .82 + .25 * Math.sin(a * 2.2);
    pts.push([x, y]);
  }
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const s = Math.min((w - 2 * pad) / (x1 - x0), (h - 2 * pad) / (y1 - y0));
  const ox = (w - (x1 - x0) * s) / 2, oy = (h - (y1 - y0) * s) / 2;
  return pts.map(([x, y]) => [ox + (x - x0) * s, oy + (y - y0) * s]);
}
const pathD = (pts) => 'M' + pts.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join(' L');
function route(w, h, color, width = 5, { trim = true, pad, halo } = {}) {
  const pts = routePoints(w, h, pad);
  const n = pts.length, cut = Math.round(n * .07);
  const shown = trim ? pts.slice(cut, n - cut) : pts;
  const haloPath = halo ? `<path d="${pathD(shown)}" fill="none" stroke="${halo}" stroke-width="${width + 5}" stroke-linecap="round" stroke-linejoin="round"/>` : '';
  return `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${haloPath}<path d="${pathD(shown)}" fill="none" stroke="${color}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}
function mapSvg(w, h, dark, routeColor) {
  const c = dark ? { land: '#1d2a3a', road: '#2c3c50', park: '#1f3529', water: '#14263b' } : { land: '#eef1f4', road: '#ffffff', park: '#d5e7cc', water: '#bcd8ef' };
  const roads = [];
  for (let i = -2; i < 9; i++) roads.push(`<path d="M${i * 52} 0 L${i * 52 + 70} ${h}" stroke="${c.road}" stroke-width="${i % 3 ? 3 : 7}"/>`);
  for (let i = 0; i < 9; i++) roads.push(`<path d="M0 ${i * 48 + 10} L${w} ${i * 48 - 14}" stroke="${c.road}" stroke-width="${i % 3 ? 3 : 7}"/>`);
  return `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" style="display:block"><rect width="${w}" height="${h}" fill="${c.land}"/>
    <path d="M0 ${h * .62} q${w * .3} -40 ${w * .55} 20 t${w * .45} -10 V${h} H0z" fill="${c.water}"/>
    <path d="M${w * .18} ${h * .18} h${w * .3} l-20 ${h * .22} h-${w * .32}z" fill="${c.park}"/>${roads.join('')}
    <g transform="translate(${w * .08} ${h * .06})">${route(w * .84, h * .62, routeColor, 5, { halo: dark ? '#0d1826' : '#ffffff' })}</g></svg>`;
}
const fort = (size, body, gate) => `<svg width="${size}" height="${size * 1.256}" viewBox="212 250 600 774" style="display:block">
  <path fill="${body}" d="M212 250h130v140h111V250h118v140h111V250h130v774H212z"/><path fill="${gate}" d="M432 1024V840a80 80 0 0 1 160 0v184z"/></svg>`;
const brand = (c, size = 18) => `<div class="brand">${fort(size, c.fort, c.fortGate)}<span style="font-size:${size + 4}px;color:${c.text}">TRÈS FORT</span></div>`;

// Two looks per card: navy (the icon) and paper (light mode).
const looks = {
  navy: { bg: L.fortNavy ?? '#15273e', text: '#f2f5f9', muted: L.fortLabel ?? '#83a4ce', rule: '#2a4466', orange: L.fortOrangeText ?? '#ee694f',
    route: L.fortOrange ?? '#ed4929', fort: L.fortOrange ?? '#ed4929', fortGate: L.fortNavy ?? '#15273e', done: D.done, raised: L.heroRaised ?? '#2a4466', dark: true },
  paper: { bg: L.bg, text: L.text, muted: L.muted, rule: L.surface2, orange: L.signal, route: L.signal, fort: L.fortOrange ?? '#ed4929',
    fortGate: L.fortNavy ?? '#15273e', done: L.done, raised: L.surface2, dark: false },
};

const baseCss = `@font-face { font-family: Bebas; src: url('${bebas}'); }
* { box-sizing: border-box; } html, body { margin: 0; }
.story { width: 360px; height: 640px; position: relative; overflow: hidden; font: 14px/1.25 -apple-system, 'SF Pro Text', Inter, system-ui, sans-serif; -webkit-font-smoothing: antialiased; }
.d { font-family: Bebas, 'Arial Narrow', sans-serif; font-weight: 400; line-height: .9; letter-spacing: .01em; }
.lab { font-size: 9.5px; font-weight: 700; letter-spacing: 1.8px; text-transform: uppercase; }
.brand { display: flex; align-items: center; gap: 7px; } .brand span { font-family: Bebas, sans-serif; letter-spacing: 1.5px; line-height: 1; }
.row { display: flex; align-items: center; } .sp { flex: 1; }
.grid3 { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; }`;

// A: Poster. The route as a shape (no streets), the distance as the headline.
function poster(c) {
  return `<div class="story" style="background:${c.bg};color:${c.text};padding:26px 26px 22px;display:flex;flex-direction:column">
  <div class="row">${brand(c)}<span class="sp"></span><span class="lab" style="color:${c.muted}">${run.date}</span></div>
  <div style="margin:22px auto 6px">${route(300, 220, c.route, 6)}</div>
  <div class="lab" style="color:${c.orange};font-size:11px">${run.name}</div>
  <div class="row" style="align-items:flex-end;gap:8px;margin-top:6px"><span class="d" style="font-size:132px">${run.dist}</span><span class="d" style="font-size:40px;margin-bottom:12px">MI</span></div>
  <div style="height:1px;background:${c.rule};margin:14px 0 14px"></div>
  <div class="grid3">${[['Time', run.time, ''], ['Pace', run.pace, '/mi'], ['Heart rate', run.hr, 'bpm']].map(([k, v, u]) =>
    `<div><div class="lab" style="color:${c.muted}">${k}</div><div class="d" style="font-size:38px;margin-top:6px">${v}<span style="font-size:18px;margin-left:3px;color:${c.muted}">${u}</span></div></div>`).join('')}</div>
  <span class="sp"></span>
  <div class="row" style="font-size:11px;color:${c.muted}"><span>Everything you train. One plan.</span><span class="sp"></span><span style="font-weight:700;color:${c.text}">tresfort.app</span></div>
</div>`;
}

// B: Map. A muted map on top, figures and mile splits below.
function mapCard(c) {
  const secs = run.splits.map(([, t]) => { const [m, s] = t.split(':').map(Number); return m * 60 + s; });
  const best = Math.min(...secs), worst = Math.max(...secs);
  return `<div class="story" style="background:${c.bg};color:${c.text}">
  <div style="position:relative">${mapSvg(360, 300, c.dark, c.route)}
    <div style="position:absolute;inset:auto 0 0 0;height:70px;background:linear-gradient(to bottom, transparent, ${c.bg})"></div>
    <div style="position:absolute;left:18px;top:18px;padding:7px 10px;border-radius:10px;background:${c.bg}e6">${brand(c, 14)}</div></div>
  <div style="padding:0 24px">
    <div class="d" style="font-size:40px">${run.name.toUpperCase()}</div>
    <div style="font-size:12px;color:${c.muted};margin-top:4px">${run.date} · Garmin Forerunner 945</div>
    <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:6px;margin-top:16px">${[['Distance', run.dist, 'mi'], ['Time', run.time, ''], ['Pace', run.pace, '/mi'], ['HR', run.hr, 'bpm']].map(([k, v, u]) =>
      `<div><div class="lab" style="color:${c.muted}">${k}</div><div class="d" style="font-size:30px;margin-top:5px">${v}<span style="font-size:14px;margin-left:2px;color:${c.muted}">${u}</span></div></div>`).join('')}</div>
    <div class="lab" style="color:${c.muted};margin-top:20px">Mile splits</div>
    <div style="margin-top:8px">${run.splits.map(([m, t], i) => {
      const w = 40 + 60 * (worst - secs[i]) / (worst - best || 1);
      return `<div class="row" style="gap:8px;height:22px"><span style="width:14px;font-size:11px;color:${c.muted};font-variant-numeric:tabular-nums">${m}</span>
        <div style="flex:1"><div style="width:${w}%;height:10px;border-radius:5px;background:${secs[i] === best ? c.orange : c.raised}"></div></div>
        <span style="width:34px;text-align:right;font-size:12px;font-weight:600;font-variant-numeric:tabular-nums">${t}</span></div>`;
    }).join('')}</div>
    <div class="row" style="font-size:11px;color:${c.muted};margin-top:14px"><span>Planned and recorded in Très Fort</span><span class="sp"></span><span style="font-weight:700;color:${c.text}">tresfort.app</span></div>
  </div></div>`;
}

// C: Sticker. Stats on a clear background, placed over the member's own photo.
function sticker(c, { background } = {}) {
  const ink = c.dark ? '#ffffff' : '#0f1d2f', shadow = c.dark ? '0 1px 6px rgb(0 0 0 / .45)' : 'none';
  const bg = background === 'checker'
    ? 'background: repeating-conic-gradient(#4a5160 0 25%, #5b6373 0 50%) 0 0 / 20px 20px'
    : background === 'photo-dark'
      ? `background: linear-gradient(180deg, #f6a96b 0%, #e9786a 30%, #6d6f9c 62%, #2b3550 100%)`
      : `background: linear-gradient(180deg, #dfeef8 0%, #f5efe3 55%, #d9c9ad 100%)`;
  const sun = background === 'photo-dark' ? '<div style="position:absolute;left:262px;top:70px;width:52px;height:52px;border-radius:26px;background:#ffd9a8;opacity:.9"></div>'
    : background === 'checker' ? '' : '<div style="position:absolute;left:46px;top:58px;width:44px;height:44px;border-radius:22px;background:#fff8e6"></div>';
  const scene = background === 'checker' ? '' : background === 'photo-dark'
    ? `<svg style="position:absolute;inset:auto 0 0 0" width="360" height="300" viewBox="0 0 360 300"><path d="M0 150 L60 110 L120 140 L190 80 L260 130 L360 90 V300 H0z" fill="#1d2438"/><path d="M150 300 L178 170 L182 170 L210 300z" fill="#3b4257"/></svg>`
    : `<svg style="position:absolute;inset:auto 0 0 0" width="360" height="300" viewBox="0 0 360 300"><path d="M0 170 Q90 120 180 160 T360 140 V300 H0z" fill="#b9a27d"/><path d="M0 230 Q120 200 360 240 V300 H0z" fill="#9c8462"/></svg>`;
  return `<div class="story" style="${bg}">${sun}${scene}
  <div style="position:absolute;left:0;right:0;top:150px;display:flex;flex-direction:column;align-items:center;color:${ink};text-shadow:${shadow}">
    <div style="filter:drop-shadow(${shadow})">${route(170, 120, c.dark ? '#ffffff' : L.fortNavy ?? '#15273e', 4, { halo: c.dark ? undefined : undefined })}</div>
    <div class="lab" style="margin-top:12px;font-size:11px;color:${ink}">${run.name} · ${run.date}</div>
    <div class="row" style="gap:28px;margin-top:12px">${[['Distance', run.dist + ' mi'], ['Pace', run.pace + ' /mi'], ['Time', run.time]].map(([k, v]) =>
      `<div style="text-align:center"><div class="lab" style="font-size:9px;opacity:.85">${k}</div><div class="d" style="font-size:36px;margin-top:4px">${v}</div></div>`).join('')}</div>
    <div class="brand" style="margin-top:16px;filter:drop-shadow(${shadow})">${fort(15, L.fortOrange ?? '#ed4929', c.dark ? '#ffffff' : L.fortNavy ?? '#15273e')}<span style="font-size:19px;color:${ink}">TRÈS FORT</span></div>
  </div></div>`;
}

// D: The plan. What was planned, what was done, and the rest of the week.
function weekFort(c, days) {
  return `<div class="row" style="gap:6px;align-items:flex-end">${days.map(([d, kind, state]) => {
    const h = state === 'rest' ? 10 : 34, col = state === 'done' || state === 'today' ? c.fort : state === 'planned' ? (c.dark ? '#556e8e' : '#798ea8') : c.raised;
    const g = kind ? icon(kind, 13, 2.2) : '';
    return `<div style="flex:1;display:flex;flex-direction:column;align-items:center;gap:5px">
      <div style="width:100%;height:${h}px;background:${col};clip-path:${state === 'rest' ? 'none' : 'polygon(0 0,28% 0,28% 26%,44% 26%,44% 0,56% 0,56% 26%,72% 26%,72% 0,100% 0,100% 100%,0 100%)'};border-radius:2px"></div>
      <span style="color:${state === 'rest' ? c.muted : c.text};height:13px">${g}</span>
      <span class="lab" style="font-size:8.5px;letter-spacing:1px;color:${state === 'today' ? c.orange : c.muted}">${d}</span></div>`;
  }).join('')}</div>`;
}
const week = [['MON', 'dumbbell', 'done'], ['TUE', 'figure.run', 'done'], ['WED', '', 'rest'], ['THU', 'dumbbell', 'done'],
  ['FRI', '', 'rest'], ['SAT', 'figure.run', 'today'], ['SUN', 'figure.soccer', 'planned']];

function planCard(c) {
  const total = laps.reduce((s, l) => s + l[3], 0);
  return `<div class="story" style="background:${c.bg};color:${c.text};padding:26px 24px 22px;display:flex;flex-direction:column">
  <div class="row">${brand(c)}<span class="sp"></span><span class="lab" style="color:${c.muted}">Week 3 of 8</span></div>
  <div class="lab" style="color:${c.orange};margin-top:22px;font-size:10.5px">Road to 3 mi at 6:00 · Mar 7</div>
  <div class="d" style="font-size:54px;margin-top:6px">${run.name.toUpperCase()}</div>
  <div class="row" style="gap:6px;margin-top:6px;font-size:13px;font-weight:600;color:${c.done}">${icon('checkmark.circle.fill', 15, 2.2)}<span>Done as planned · 3 of 3 reps on pace</span></div>
  <div style="display:flex;align-items:flex-end;gap:2px;height:74px;margin-top:18px;position:relative">
    <div style="position:absolute;left:0;right:0;bottom:${74 * .78}px;border-top:1.5px dashed ${c.muted};opacity:.7"></div>
    ${laps.map((l) => `<div style="width:${(l[3] / total) * 100}%;height:${Math.round(l[4] * 74)}px;background:${l[0].startsWith('Rep') ? c.orange : c.raised};border-radius:3px 3px 0 0"></div>`).join('')}</div>
  <div style="margin-top:12px">${laps.filter((l) => l[0] !== 'Jog').map((l) => `<div class="row" style="height:23px;font-size:12.5px;border-bottom:1px solid ${c.rule}">
    <span style="width:78px;font-weight:600">${l[0]}</span><span style="color:${c.muted}">${l[1]}</span><span class="sp"></span>
    <span style="font-weight:700;font-variant-numeric:tabular-nums">${l[2]}</span><span style="width:20px;text-align:right;color:${c.done}">${l[0].startsWith('Rep') ? icon('checkmark', 12, 2.6) : ''}</span></div>`).join('')}</div>
  <div class="grid3" style="margin-top:14px">${[['Distance', run.dist, 'mi'], ['Time', run.time, ''], ['Heart rate', run.hr, 'bpm']].map(([k, v, u]) =>
    `<div><div class="lab" style="color:${c.muted}">${k}</div><div class="d" style="font-size:28px;margin-top:4px">${v}<span style="font-size:14px;margin-left:2px;color:${c.muted}">${u}</span></div></div>`).join('')}</div>
  <span class="sp"></span>
  <div class="lab" style="color:${c.muted};margin-bottom:8px">This week</div>
  ${weekFort(c, week)}
  <div class="row" style="font-size:11px;color:${c.muted};margin-top:14px"><span>Everything you train. One plan.</span><span class="sp"></span><span style="font-weight:700;color:${c.text}">tresfort.app</span></div>
</div>`;
}

function liftCard(c) {
  const ex = [['Back squat', '5 × 5', '225 lb', true], ['Romanian deadlift', '3 × 8', '185 lb', false], ['Split squat', '3 × 10', '40 lb', false], ['Hip thrust', '3 × 10', '205 lb', false], ['Plank', '3 × 45 s', '', false]];
  return `<div class="story" style="background:${c.bg};color:${c.text};padding:26px 24px 22px;display:flex;flex-direction:column">
  <div class="row">${brand(c)}<span class="sp"></span><span class="lab" style="color:${c.muted}">Week 3 of 8</span></div>
  <div class="lab" style="color:${c.orange};margin-top:22px;font-size:10.5px">Thu, Dec 11 · Strength</div>
  <div class="d" style="font-size:54px;margin-top:6px">LOWER A</div>
  <div class="row" style="gap:6px;margin-top:6px;font-size:13px;font-weight:600;color:${c.orange}">${icon('bolt', 15, 2.2)}<span>New best: back squat 225 lb × 5</span></div>
  <div style="margin-top:18px">${ex.map(([n, s, w, best]) => `<div class="row" style="height:34px;font-size:14px;border-bottom:1px solid ${c.rule}">
    <span style="font-weight:600">${n}</span><span class="sp"></span><span style="color:${c.muted};margin-right:12px">${s}</span>
    <span style="width:64px;text-align:right;font-weight:700;font-variant-numeric:tabular-nums;color:${best ? c.orange : c.text}">${w}</span></div>`).join('')}</div>
  <div class="grid3" style="margin-top:16px">${[['Sets', '17', ''], ['Volume', '14.2k', 'lb'], ['Time', '52', 'min']].map(([k, v, u]) =>
    `<div><div class="lab" style="color:${c.muted}">${k}</div><div class="d" style="font-size:30px;margin-top:4px">${v}<span style="font-size:14px;margin-left:2px;color:${c.muted}">${u}</span></div></div>`).join('')}</div>
  <span class="sp"></span>
  <div class="lab" style="color:${c.muted};margin-bottom:8px">This week</div>
  ${weekFort(c, week.map(([d, k, s]) => [d, k, d === 'THU' ? 'today' : d === 'SAT' ? 'planned' : s]))}
  <div class="row" style="font-size:11px;color:${c.muted};margin-top:14px"><span>Everything you train. One plan.</span><span class="sp"></span><span style="font-weight:700;color:${c.text}">tresfort.app</span></div>
</div>`;
}

// The in-app Share sheet (from a run's detail): the card, its style, privacy, where it goes.
function shareSheet(mode) {
  const t = mode === 'dark' ? D : L, c = looks.navy;
  const toggles = [['Show the map', 'Map style only', true], ['Hide start and finish', 'Trims the first and last 0.1 mi', true], ['Show heart rate', '', true]];
  const toggle = (on) => `<div style="width:51px;height:31px;border-radius:16px;background:${on ? t.done : t.surface2};position:relative"><div style="position:absolute;top:2px;${on ? 'right' : 'left'}:2px;width:27px;height:27px;border-radius:14px;background:#fff;box-shadow:0 2px 4px rgb(0 0 0 / .2)"></div></div>`;
  return `<div style="width:402px;height:874px;background:${t.bg};color:${t.text};font:17px/1.3 -apple-system,Inter,system-ui,sans-serif;position:relative;overflow:hidden">
  <div style="height:54px"></div>
  <div class="row" style="padding:0 16px;height:44px"><span style="color:${t.accent}">Cancel</span><span class="sp"></span><span style="font-weight:600">Share run</span><span class="sp"></span><span style="width:52px"></span></div>
  <div style="display:flex;gap:14px;justify-content:center;margin-top:8px;align-items:center">
    <div style="width:120px;height:213px;overflow:hidden;border-radius:12px;opacity:.5"><div style="transform:scale(.333);transform-origin:0 0">${planCard(c)}</div></div>
    <div style="width:198px;height:352px;overflow:hidden;border-radius:16px;box-shadow:0 8px 28px rgb(0 0 0 / .25)"><div style="transform:scale(.55);transform-origin:0 0">${poster(c)}</div></div>
    <div style="width:120px;height:213px;overflow:hidden;border-radius:12px;opacity:.5"><div style="transform:scale(.333);transform-origin:0 0">${mapCard(c)}</div></div></div>
  <div style="display:flex;gap:6px;justify-content:center;margin-top:12px">${[0, 1, 2, 3].map((i) => `<span style="width:7px;height:7px;border-radius:4px;background:${i === 1 ? t.text : t.dim}"></span>`).join('')}</div>
  <div style="margin:14px 16px 0;background:${t.surface};border-radius:14px;padding:0 16px">${toggles.map(([k, s, on], i) => `<div class="row" style="min-height:52px;${i ? `border-top:1px solid ${t.surface2}` : ''}"><div><div style="font-size:16px">${k}</div>${s ? `<div style="font-size:12px;color:${t.muted}">${s}</div>` : ''}</div><span class="sp"></span>${toggle(on)}</div>`).join('')}</div>
  <div style="position:absolute;left:16px;right:16px;bottom:34px">
    <div style="height:52px;border-radius:12px;background:${t.signalFill ?? '#ee694f'};color:${t.onSignal ?? '#091628'};display:flex;align-items:center;justify-content:center;gap:8px;font-weight:700;font-size:17px">${icon('paperplane', 18, 2.2)}Share to Stories</div>
    <div class="row" style="margin-top:14px;justify-content:space-around;color:${t.accent};font-size:16px;font-weight:600"><span>Save image</span><span>Copy</span><span>More…</span></div></div>
</div>`;
}

// ---- Round 2 (2026-12-14): sticker first, the plan card tidied ----------
function photo(kind) {
  if (kind === 'checker') return { bg: 'background: repeating-conic-gradient(#4a5160 0 25%, #5b6373 0 50%) 0 0 / 20px 20px', layers: '' };
  if (kind === 'dusk') return { bg: 'background: linear-gradient(180deg, #f6a96b 0%, #e9786a 30%, #6d6f9c 62%, #2b3550 100%)',
    layers: '<div style="position:absolute;left:262px;top:70px;width:52px;height:52px;border-radius:26px;background:#ffd9a8;opacity:.9"></div><svg style="position:absolute;inset:auto 0 0 0" width="360" height="300" viewBox="0 0 360 300"><path d="M0 150 L60 110 L120 140 L190 80 L260 130 L360 90 V300 H0z" fill="#1d2438"/><path d="M150 300 L178 170 L182 170 L210 300z" fill="#3b4257"/></svg>' };
  if (kind === 'gym') return { bg: 'background: radial-gradient(260px 200px at 70% 30%, #6b6f78, #2a2d33 70%, #1a1c20)',
    layers: '<svg style="position:absolute;inset:0" width="360" height="640" viewBox="0 0 360 640"><rect x="0" y="420" width="360" height="220" fill="#22252b"/><rect x="40" y="190" width="280" height="10" rx="5" fill="#9aa0a8"/><rect x="34" y="140" width="22" height="110" rx="6" fill="#121418"/><rect x="304" y="140" width="22" height="110" rx="6" fill="#121418"/><rect x="60" y="155" width="14" height="80" rx="4" fill="#121418"/><rect x="286" y="155" width="14" height="80" rx="4" fill="#121418"/></svg>' };
  return { bg: 'background: linear-gradient(180deg, #dfeef8 0%, #f5efe3 55%, #d9c9ad 100%)',
    layers: '<div style="position:absolute;left:46px;top:58px;width:44px;height:44px;border-radius:22px;background:#fff8e6"></div><svg style="position:absolute;inset:auto 0 0 0" width="360" height="300" viewBox="0 0 360 300"><path d="M0 170 Q90 120 180 160 T360 140 V300 H0z" fill="#b9a27d"/><path d="M0 230 Q120 200 360 240 V300 H0z" fill="#9c8462"/></svg>' };
}
const inkFor = (white) => white ? { ink: '#ffffff', soft: 'rgb(255 255 255 / .78)', shadow: '0 1px 6px rgb(0 0 0 / .45)', bar: 'rgb(255 255 255 / .38)' }
  : { ink: '#0f1d2f', soft: 'rgb(15 29 47 / .72)', shadow: 'none', bar: 'rgb(15 29 47 / .22)' };
const orangeOn = (white) => white ? (L.fortOrangeText ?? '#ee694f') : L.signal;

// C2: the sticker as a compact block in a corner, so the photo leads.
function stickerCorner(white, kind) {
  const p = photo(kind), k = inkFor(white);
  return `<div class="story" style="${p.bg}">${p.layers}
  <div style="position:absolute;left:24px;bottom:150px;color:${k.ink};text-shadow:${k.shadow}">
    <div class="row" style="gap:14px;align-items:flex-end"><div style="filter:drop-shadow(${k.shadow})">${route(78, 64, k.ink, 3, { pad: 4 })}</div>
      <div><div class="lab" style="color:${k.soft}">${run.name} · ${run.date}</div><div class="d" style="font-size:64px;margin-top:2px">${run.dist}<span style="font-size:26px;margin-left:4px">MI</span></div></div></div>
    <div class="row" style="gap:18px;margin-top:8px;font-size:15px;font-weight:700;font-variant-numeric:tabular-nums"><span>${run.time}</span><span>${run.pace} /mi</span><span>${run.hr} bpm</span></div>
    <div class="brand" style="margin-top:12px;filter:drop-shadow(${k.shadow})">${fort(13, L.fortOrange ?? '#ed4929', white ? '#ffffff' : L.fortNavy ?? '#15273e')}<span style="font-size:16px;color:${k.ink}">TRÈS FORT</span></div>
  </div></div>`;
}

// The week as small fort towers, quiet enough for a sticker or a card.
function towers(colors, days, { h = 26, label = true } = {}) {
  return `<div class="row" style="gap:5px;align-items:flex-end">${days.map(([d, state]) => {
    const tall = state !== 'rest', fill = state === 'done' || state === 'today' ? colors.done : state === 'planned' ? colors.planned : colors.rest;
    const outline = state === 'planned' && colors.outline ? `box-shadow: inset 0 0 0 1.5px ${colors.outline};background:transparent;` : `background:${fill};`;
    return `<div style="flex:1;display:flex;flex-direction:column;align-items:center;gap:5px">
      <div style="width:100%;height:${tall ? h : 6}px;${outline}clip-path:${tall ? 'polygon(0 0,28% 0,28% 24%,44% 24%,44% 0,56% 0,56% 24%,72% 24%,72% 0,100% 0,100% 100%,0 100%)' : 'none'};border-radius:2px"></div>
      ${label ? `<span class="lab" style="font-size:8.5px;letter-spacing:.5px;color:${state === 'today' ? colors.today : colors.label}">${d}</span>` : ''}</div>`;
  }).join('')}</div>`;
}
const week2 = [['M', 'done'], ['T', 'done'], ['W', 'rest'], ['T', 'done'], ['F', 'rest'], ['S', 'today'], ['S', 'planned']];
const reps = laps.filter((l) => l[0].startsWith('Rep'));

// D tidied: one headline, the three reps against the target, three numbers, the week.
function planClean(c) {
  const lo = 7 * 60 + 15, hi = 7 * 60 + 45, sec = (t) => { const [m, s] = t.split(':').map(Number); return m * 60 + s; };
  const hgt = (t) => 40 + 80 * (hi - sec(t)) / (hi - lo), target = hgt('7:30');
  return `<div class="story" style="background:${c.bg};color:${c.text};padding:26px 26px 22px;display:flex;flex-direction:column">
  <div class="row">${brand(c)}<span class="sp"></span><span class="lab" style="color:${c.muted}">${run.date}</span></div>
  <div style="margin-top:56px" class="lab"><span style="color:${c.orange}">Week 3 of 8</span><span style="color:${c.muted}"> · Road to 3 mi at 6:00</span></div>
  <div class="d" style="font-size:64px;margin-top:8px">${run.name.toUpperCase()}</div>
  <div class="row" style="gap:6px;margin-top:8px;font-size:14px;font-weight:600;color:${c.done}">${icon('checkmark.circle.fill', 16, 2.2)}<span>Done as planned</span></div>
  <div style="position:relative;height:150px;margin-top:30px;display:flex;align-items:flex-end;gap:14px;padding-right:58px">
    <div style="position:absolute;left:0;right:56px;bottom:${target}px;border-top:1.5px dashed ${c.muted}"></div>
    <div class="lab" style="position:absolute;right:0;bottom:${target - 6}px;width:50px;text-align:right;line-height:1.1;color:${c.muted}">7:30<br>target</div>
    ${reps.map((l) => `<div style="flex:1;display:flex;flex-direction:column;align-items:center;justify-content:flex-end;height:100%">
      <span class="d" style="font-size:24px;margin-bottom:6px">${l[2]}</span><div style="width:100%;height:${hgt(l[2])}px;background:${c.orange};border-radius:4px 4px 0 0"></div></div>`).join('')}
  </div>
  <div class="lab" style="color:${c.muted};margin-top:8px;padding-right:58px;text-align:center">3 × 1 mile</div>
  <div class="grid3" style="margin-top:26px">${[['Distance', run.dist, 'mi'], ['Time', run.time, ''], ['Heart rate', run.hr, 'bpm']].map(([k, v, u]) =>
    `<div><div class="lab" style="color:${c.muted}">${k}</div><div class="d" style="font-size:34px;margin-top:5px">${v}<span style="font-size:15px;margin-left:2px;color:${c.muted}">${u}</span></div></div>`).join('')}</div>
  <span class="sp"></span>
  <div class="row" style="margin-bottom:10px"><span class="lab" style="color:${c.muted}">This week</span><span class="sp"></span><span style="font-size:11px;color:${c.muted}">2 lifts · 2 runs · soccer Sun</span></div>
  ${towers({ done: c.fort, planned: c.dark ? '#556e8e' : '#798ea8', rest: c.raised, label: c.muted, today: c.orange }, week2)}
  <div style="height:1px;background:${c.rule};margin:16px 0 12px"></div>
  <div class="row" style="font-size:11px;color:${c.muted}"><span>Everything you train. One plan.</span><span class="sp"></span><span style="font-weight:700;color:${c.text}">tresfort.app</span></div>
</div>`;
}

// D as a sticker: the same story (planned, done, the week) over a photo.
function planSticker(white, kind, lift = false) {
  const p = photo(kind), k = inkFor(white), o = orangeOn(white);
  const title = lift ? 'LOWER A' : 'TEMPO RUN';
  const line = lift ? `${icon('bolt', 14, 2.4)}<span>New best · back squat 225 lb × 5</span>` : `${icon('checkmark.circle.fill', 14, 2.4)}<span>Done as planned · 3 × 1 mi @ 7:30</span>`;
  const middle = lift
    ? `<div class="row" style="gap:22px;margin-top:14px">${[['Sets', '17'], ['Volume', '14.2k lb'], ['Time', '52 min']].map(([a, b]) => `<div><div class="lab" style="font-size:9px;color:${k.soft}">${a}</div><div class="d" style="font-size:32px;margin-top:3px">${b}</div></div>`).join('')}</div>`
    : `<div class="row" style="gap:10px;margin-top:14px;align-items:flex-end;height:74px">${reps.map((l, i) => `<div style="width:54px;display:flex;flex-direction:column;align-items:center"><span class="d" style="font-size:20px;margin-bottom:4px">${l[2]}</span><div style="width:100%;height:${[34, 40, 28][i]}px;background:${o};border-radius:3px 3px 0 0;box-shadow:${white ? '0 1px 6px rgb(0 0 0 / .35)' : 'none'}"></div></div>`).join('')}
       <div style="margin-left:8px"><div class="lab" style="font-size:9px;color:${k.soft}">Distance</div><div class="d" style="font-size:26px">${run.dist} mi</div><div class="lab" style="font-size:9px;color:${k.soft};margin-top:4px">Time</div><div class="d" style="font-size:26px">${run.time}</div></div></div>`;
  const wk = lift ? week2.map(([d, s], i) => [d, i === 3 ? 'today' : i === 5 ? 'planned' : s]) : week2;
  return `<div class="story" style="${p.bg}">${p.layers}
  <div style="position:absolute;left:28px;right:28px;bottom:120px;color:${k.ink};text-shadow:${k.shadow}">
    <div class="lab" style="color:${k.soft}">Week 3 of 8 · ${lift ? 'Thu, Dec 11' : run.date}</div>
    <div class="d" style="font-size:52px;margin-top:4px">${title}</div>
    <div class="row" style="gap:6px;margin-top:4px;font-size:13px;font-weight:700;color:${white ? '#ffffff' : k.ink}">${line}</div>
    ${middle}
    <div style="margin-top:16px;width:190px;filter:drop-shadow(${k.shadow})">${towers({ done: o, planned: 'transparent', outline: k.ink, rest: k.bar, label: k.soft, today: k.ink }, wk, { h: 20 })}</div>
    <div class="brand" style="margin-top:14px;filter:drop-shadow(${k.shadow})">${fort(13, L.fortOrange ?? '#ed4929', white ? '#ffffff' : L.fortNavy ?? '#15273e')}<span style="font-size:16px;color:${k.ink}">TRÈS FORT</span></div>
  </div></div>`;
}

// The Share sheet, round 2: your photo behind the sticker, a link that rides along.
function shareSheet2(mode) {
  const t = mode === 'dark' ? D : L;
  const toggle = (on) => `<div style="width:51px;height:31px;border-radius:16px;background:${on ? t.done : t.surface2};position:relative;flex:none"><div style="position:absolute;top:2px;${on ? 'right' : 'left'}:2px;width:27px;height:27px;border-radius:14px;background:#fff;box-shadow:0 2px 4px rgb(0 0 0 / .2)"></div></div>`;
  const chips = ['Stats', 'Plan', 'Card'].map((n, i) => `<span style="padding:7px 14px;border-radius:16px;font-size:14px;font-weight:600;${i === 1 ? `background:${t.accent};color:${t.onAccent ?? '#fff'}` : `background:${t.surface2};color:${t.text}`}">${n}</span>`).join('');
  return `<div style="width:402px;height:874px;background:${t.bg};color:${t.text};font:17px/1.3 -apple-system,Inter,system-ui,sans-serif;position:relative;overflow:hidden">
  <div style="height:54px"></div>
  <div class="row" style="padding:0 16px;height:44px"><span style="color:${t.accent}">Cancel</span><span class="sp"></span><span style="font-weight:600">Share run</span><span class="sp"></span><span style="width:52px"></span></div>
  <div style="display:flex;justify-content:center;margin-top:6px"><div style="width:198px;height:352px;overflow:hidden;border-radius:16px;box-shadow:0 8px 28px rgb(0 0 0 / .25);position:relative"><div style="transform:scale(.55);transform-origin:0 0">${planSticker(true, 'dusk')}</div>
    <div style="position:absolute;right:8px;top:8px;padding:5px 9px;border-radius:12px;background:rgb(0 0 0 / .45);color:#fff;font-size:12px;font-weight:600" class="row">${icon('square.and.pencil', 12, 2.2)}<span style="margin-left:4px">Photo</span></div></div></div>
  <div class="row" style="gap:8px;justify-content:center;margin-top:14px">${chips}</div>
  <div style="margin:14px 16px 0;background:${t.surface};border-radius:14px;padding:0 16px">
    <div class="row" style="min-height:52px"><div><div style="font-size:16px">Hide start and finish</div><div style="font-size:12px;color:${t.muted}">Trims the first and last 0.1 mi of the route</div></div><span class="sp"></span>${toggle(true)}</div>
    <div class="row" style="min-height:52px;border-top:1px solid ${t.surface2}"><div style="font-size:16px">Show heart rate</div><span class="sp"></span>${toggle(true)}</div></div>
  <div style="position:absolute;left:16px;right:16px;bottom:34px">
    <div class="row" style="gap:8px;font-size:13px;color:${t.muted};margin-bottom:10px;justify-content:center">${icon('arrow.up.right.square', 14, 2)}<span>Copies your tresfort.app link. Paste it with a Link sticker.</span></div>
    <div style="height:52px;border-radius:12px;background:${t.signalFill ?? '#ee694f'};color:${t.onSignal ?? '#091628'};display:flex;align-items:center;justify-content:center;gap:8px;font-weight:700;font-size:17px">${icon('paperplane', 18, 2.2)}Share to Stories</div>
    <div class="row" style="margin-top:14px;justify-content:space-around;color:${t.accent};font-size:16px;font-weight:600"><span>Save image</span><span>More…</span></div></div>
</div>`;
}

const round = process.argv.includes('--round') ? process.argv[process.argv.indexOf('--round') + 1] : '1';
const pages = round === '2' ? [
  ['C1-stats-centered-dusk', sticker(looks.navy, { background: 'photo-dark' })], ['C2-stats-corner-dusk', stickerCorner(true, 'dusk')],
  ['C2-stats-corner-day', stickerCorner(false, 'day')], ['C-stats-alone', stickerCorner(true, 'checker')],
  ['D-plan-sticker-run', planSticker(true, 'dusk')], ['D-plan-sticker-run-day', planSticker(false, 'day')],
  ['D-plan-sticker-lift', planSticker(true, 'gym', true)], ['D-plan-sticker-alone', planSticker(true, 'checker')],
  ['D-plan-card-navy', planClean(looks.navy)], ['D-plan-card-paper', planClean(looks.paper)],
] : [
  ['A-poster-navy', poster(looks.navy)], ['A-poster-paper', poster(looks.paper)],
  ['B-map-navy', mapCard(looks.navy)], ['B-map-paper', mapCard(looks.paper)],
  ['C-sticker-white-on-photo', sticker(looks.navy, { background: 'photo-dark' })], ['C-sticker-navy-on-photo', sticker(looks.paper, { background: 'photo-light' })],
  ['C-sticker-alone', sticker(looks.navy, { background: 'checker' })],
  ['D-plan-run-navy', planCard(looks.navy)], ['D-plan-run-paper', planCard(looks.paper)],
  ['D-plan-lift-navy', liftCard(looks.navy)], ['D-plan-lift-paper', liftCard(looks.paper)],
];

function loadPlaywright() {
  const require = createRequire(import.meta.url);
  try { return require('playwright'); } catch {}
  return createRequire(path.join(execSync('npm root -g').toString().trim(), 'noop.js'))('playwright');
}
const { chromium } = loadPlaywright();
const browser = await chromium.launch({ headless: true }).catch(() => chromium.launch({ headless: true, executablePath: '/opt/pw-browsers/chromium' }));
async function shoot(name, body, w, h, scale) {
  const html = path.join(out, `${name}.html`);
  writeFileSync(html, `<!doctype html><html><head><meta charset="utf-8"><style>${baseCss}</style></head><body>${body}</body></html>`);
  const pg = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: scale });
  await pg.goto(pathToFileURL(html).href);
  await pg.evaluate(() => document.fonts.ready);
  await pg.screenshot({ path: path.join(out, `${name}.png`) });
  await pg.close();
}
for (const [name, body] of pages) await shoot(name, body, 360, 640, 3);
const sheet = round === '2' ? shareSheet2 : shareSheet;
await shoot('share-sheet-light', sheet('light'), 402, 874, 2);
await shoot('share-sheet-dark', sheet('dark'), 402, 874, 2);

const groups = round === '2' ? [
  ['Stats sticker (C): over your own photo', ['C1-stats-centered-dusk', 'C2-stats-corner-dusk', 'C2-stats-corner-day', 'C-stats-alone']],
  ['Plan sticker (D as a sticker): planned vs done + your week', ['D-plan-sticker-run', 'D-plan-sticker-run-day', 'D-plan-sticker-lift', 'D-plan-sticker-alone']],
  ['Plan card (D tidied): for when there is no photo', ['D-plan-card-navy', 'D-plan-card-paper']],
] : [
  ['A · Poster: route shape, big distance', ['A-poster-navy', 'A-poster-paper']],
  ['B · Map: muted map, splits', ['B-map-navy', 'B-map-paper']],
  ['C · Sticker: stats over your own photo', ['C-sticker-white-on-photo', 'C-sticker-navy-on-photo', 'C-sticker-alone']],
  ['D · The plan: planned vs done + your week', ['D-plan-run-navy', 'D-plan-run-paper', 'D-plan-lift-navy', 'D-plan-lift-paper']],
];
const fig = (n, cap) => `<figure style="margin:0"><img src="${pathToFileURL(path.join(out, n + '.png')).href}" style="width:216px;border-radius:14px;display:block;box-shadow:0 2px 10px #0002"><figcaption style="font-size:12px;margin-top:5px;color:#555">${cap}</figcaption></figure>`;
const board = `<!doctype html><html><body style="margin:0;padding:28px;background:#e5e3de;font:600 15px Inter,-apple-system,sans-serif;color:#15273e">
<h1 style="margin:0 0 4px;font-size:24px">${round === '2' ? 'Story share cards, round 2: stickers first, plan card tidied' : 'Story share cards: four directions'}</h1><p style="margin:0 0 20px;font-weight:400;color:#444">Fictional data and stand-in photos. Cards are 1080 × 1920 (Instagram Stories). Start and finish of the route are trimmed on every card.</p>
${groups.map(([t, names]) => `<h2 style="margin:8px 0 10px;font-size:18px">${t}</h2><div style="display:flex;gap:14px;margin-bottom:22px">${names.map((n) => fig(n, n.replace(/^[A-D]\d?-/, '').replace(/-/g, ' '))).join('')}</div>`).join('')}
<h2 style="margin:8px 0 10px;font-size:18px">${round === '2' ? 'In the app: pick a style, swap the photo, share (the link is copied for a Link sticker)' : 'In the app: Share from a run (any direction)'}</h2><div style="display:flex;gap:14px">${['share-sheet-light', 'share-sheet-dark'].map((n) => `<figure style="margin:0"><img src="${pathToFileURL(path.join(out, n + '.png')).href}" style="width:241px;border-radius:26px;display:block;border:1px solid #0002"><figcaption style="font-size:12px;margin-top:5px;color:#555">${n.replace('share-sheet-', 'share sheet · ')}</figcaption></figure>`).join('')}</div>
</body></html>`;
writeFileSync(path.join(out, 'board.html'), board);
const pg = await browser.newPage({ viewport: { width: 1000, height: 600 }, deviceScaleFactor: 1.5 });
await pg.goto(pathToFileURL(path.join(out, 'board.html')).href);
await pg.waitForTimeout(300);
await pg.screenshot({ path: path.join(out, 'board.png'), fullPage: true });
await browser.close();
console.log(`Wrote ${pages.length + 2} images and board.png to ${out}`);
