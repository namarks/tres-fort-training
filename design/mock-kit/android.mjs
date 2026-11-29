#!/usr/bin/env node
// Android screens for the mock kit (docs/plans/android-app P2): three ways
// the native Kotlin + Compose app could look, each drawn as Today and the
// lifting runner, plus the shared sign-in screen, at 412 x 915 dp (a Pixel 9
// class phone). Colors are the app's own tokens, read from
// ios/Shared/BrandPalette.swift like every other mock.
//
//   A  Same as the iPhone: the iOS screens carried over as they are.
//   B  Material 3 in navy and orange: Android's own components, with the
//      Tres Fort colors mapped onto Material's color roles.
//   C  Android frame, Tres Fort inside: Material navigation, app bars,
//      buttons and sheets; Tres Fort's cards, navy Up next row and type.
//
// Writes android-options.png (light), android-dark.png, one PNG per screen,
// and the HTML beside them, into out/ or the folder given.
//
//   node design/mock-kit/android.mjs [outDir]
import { writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';
import { readPalette } from './tokens.mjs';
import { icon } from './icons.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../..');
const out = path.resolve(process.argv[2] ?? path.join(here, 'out'));
const palette = readPalette();
const font = (f) => pathToFileURL(path.join(repo, 'ios/TresFort/Fonts', f)).href;
const kebab = (s) => s.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
const vars = (t) => Object.entries(t).map(([k, v]) => `--${kebab(k)}:${v};`).join('');

const W = 412, H = 915;

// Material symbols the kit doesn't have (24 dp, outlined).
const md = {
  back: '<path d="M20 12H5M11 5l-7 7 7 7"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  more: '<circle cx="12" cy="5" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="12" cy="19" r="1"/>',
  minus: '<path d="M5 12h14"/>',
  timer: '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 1.5M9 2h6"/>',
};
const mi = (n, s = 24, w = 2) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round">${md[n]}</svg>`;
const fort = (s) => `<svg width="${s}" height="${s}" viewBox="0 0 1024 1024"><rect width="1024" height="1024" rx="230" fill="#15273e"/><path fill="#ed4929" d="M212 250h130v140h111V250h118v140h111V250h130v774H212z"/><path fill="#15273e" d="M432 1024V840a80 80 0 0 1 160 0v184z"/></svg>`;

const css = `
@font-face { font-family: Bebas; src: url('${font('BebasNeue-Regular.ttf')}'); }
@font-face { font-family: JBM; font-weight: 700; src: url('${font('JetBrainsMono-Bold.ttf')}'); }
* { box-sizing: border-box; }
html, body { margin: 0; }
body { width: ${W}px; height: ${H}px; overflow: hidden; position: relative; background: var(--bg); color: var(--text);
  font: 16px/1.3 Roboto, Inter, system-ui, sans-serif; -webkit-font-smoothing: antialiased; }
.disp { font-family: Bebas, sans-serif; font-weight: 400; line-height: 1; letter-spacing: .01em; }
.num { font-family: JBM, monospace; font-weight: 700; font-variant-numeric: tabular-nums; }
.tab-nums { font-variant-numeric: tabular-nums; }
.sec { font-size: 11px; font-weight: 700; letter-spacing: 2px; text-transform: uppercase; color: var(--muted); }
.muted { color: var(--muted); }
/* Android status bar and gesture handle */
.status { height: 40px; display: flex; justify-content: space-between; align-items: center; padding: 0 22px 0 26px; font-size: 14px; font-weight: 500; }
.status .ic { display: flex; gap: 6px; align-items: center; }
.gesture { position: absolute; bottom: 8px; left: 50%; width: 108px; height: 4px; margin-left: -54px; border-radius: 2px; background: var(--text); opacity: .8; }
.g { width: 32px; height: 32px; border-radius: 9px; display: grid; place-items: center; background: var(--surface2); color: var(--accent); flex: none; }
.g.done { background: none; color: var(--done); }
.row { display: flex; align-items: center; gap: 12px; padding: 12px 14px; border-top: 1px solid var(--surface2); }
.row:first-child { border-top: 0; }
.row .t { font-weight: 600; font-size: 16px; } .row .s { font-size: 13.5px; color: var(--muted); margin-top: 1px; }
.row .a { margin-left: auto; color: var(--accent); font-weight: 600; font-size: 15px; display: flex; gap: 14px; align-items: center; }
.list { background: var(--surface); border-radius: 14px; overflow: hidden; }
.hero { background: var(--hero); color: #f2f5f9; }
.hero .muted { color: #a8b6c8; }
.start { background: var(--signal-fill); color: var(--on-signal); font-weight: 600; font-size: 15px; padding: 9px 18px; border-radius: 10px; }
.week { display: grid; grid-template-columns: repeat(7, 1fr); text-align: center; gap: 4px; }
.week .tw { height: 44px; display: flex; align-items: flex-end; justify-content: center; }
.week .tw i { display: block; width: 18px; height: 10px; border-radius: 3px 3px 0 0; background: var(--surface2); }
.week .tw i.trained { height: 40px; background: var(--fort-orange); }
.week .tw i.plan { height: 40px; background: var(--week-planned); }
.week .l { font-size: 11px; font-weight: 700; color: var(--muted); margin-top: 4px; }
.week .n { font-size: 13px; font-weight: 600; width: 26px; height: 26px; line-height: 26px; margin: 2px auto 0; border-radius: 13px; }
.week .now .n { box-shadow: inset 0 0 0 2px var(--signal); color: var(--signal); }
.up { display: flex; align-items: center; gap: 12px; padding: 10px 14px; border-top: 1px solid var(--surface2); }
.up:first-child { border-top: 0; }
.up .d { width: 36px; text-align: center; } .up .d .w { font-size: 11px; font-weight: 700; color: var(--muted); } .up .d .n { font-size: 19px; font-weight: 600; }
.step { display: flex; align-items: center; justify-content: space-between; }
.step .b { width: 48px; height: 48px; display: grid; place-items: center; color: var(--accent); background: var(--surface2); }
.step .v { text-align: center; } .step .v .num { font-size: 40px; line-height: 1; } .step .v .u { font-size: 12px; color: var(--muted); font-weight: 600; margin-top: 4px; letter-spacing: 1px; text-transform: uppercase; }
.dots { display: flex; gap: 6px; } .dots i { width: 26px; height: 5px; border-radius: 3px; background: var(--surface2); display: block; }
.dots i.ok { background: var(--done); } .dots i.on { background: var(--signal); }

/* ---- A: the iPhone screens as they are ---- */
.A .bar { height: 48px; display: grid; grid-template-columns: 1fr auto 1fr; align-items: center; padding: 0 16px; }
.A .bar .t { font-weight: 600; font-size: 17px; }
.A .round { width: 40px; height: 40px; border-radius: 20px; display: grid; place-items: center; background: var(--surface); box-shadow: 0 1px 6px rgb(0 0 0 / .12); justify-self: end; color: var(--text); }
.A .tabs { position: absolute; left: 18px; right: 18px; bottom: 24px; height: 62px; border-radius: 31px; background: color-mix(in srgb, var(--surface) 90%, transparent);
  box-shadow: 0 6px 24px rgb(0 0 0 / .14); display: flex; justify-content: space-around; align-items: center; }
.A .tabs .tb { display: flex; flex-direction: column; align-items: center; gap: 2px; font-size: 10px; font-weight: 600; width: 70px; height: 52px; justify-content: center; border-radius: 26px; }
.A .tabs .tb.on { color: var(--signal); background: color-mix(in srgb, var(--text) 8%, transparent); }
.A .primary { height: 58px; border-radius: 12px; }
.A .step .b { border-radius: 12px; }

/* ---- B: Material 3 ---- */
.B { --m-primary: var(--accent); --m-on-primary: var(--on-accent); --m-pc: color-mix(in srgb, var(--accent) 16%, var(--surface)); --m-surface-c: color-mix(in srgb, var(--accent) 6%, var(--bg)); }
.B .bar { height: 64px; display: flex; align-items: center; gap: 8px; padding: 0 4px 0 16px; }
.B .bar .t { font-size: 22px; font-weight: 400; flex: 1; }
.B .large { padding: 6px 16px 14px; font-size: 32px; font-weight: 400; }
.B .ib { width: 48px; height: 48px; display: grid; place-items: center; color: var(--text); }
.B .tabs { position: absolute; left: 0; right: 0; bottom: 0; height: 92px; background: var(--m-surface-c); display: flex; justify-content: space-around; padding-top: 12px; }
.B .tabs .tb { display: flex; flex-direction: column; align-items: center; gap: 4px; font-size: 12px; font-weight: 500; color: var(--muted); width: 80px; }
.B .tabs .tb .pill { width: 64px; height: 32px; border-radius: 16px; display: grid; place-items: center; }
.B .tabs .tb.on { color: var(--text); } .B .tabs .tb.on .pill { background: var(--m-pc); color: var(--accent); }
.B .card { background: var(--m-surface-c); border-radius: 12px; }
.B .list { border-radius: 12px; background: var(--m-surface-c); }
.B .row { border-top: 0; }
.B .start { border-radius: 20px; padding: 10px 22px; }
.B .fab { position: absolute; right: 16px; bottom: 108px; height: 56px; border-radius: 16px; padding: 0 20px 0 16px; display: flex; align-items: center; gap: 10px;
  background: var(--m-pc); color: var(--accent); font-weight: 600; font-size: 15px; box-shadow: 0 3px 8px rgb(0 0 0 / .18); }
.B .primary { height: 56px; border-radius: 28px; }
.B .step .b { border-radius: 24px; background: var(--m-pc); }
.B .chip { display: inline-flex; align-items: center; gap: 6px; height: 32px; padding: 0 12px; border-radius: 8px; border: 1px solid var(--dim); font-size: 14px; font-weight: 500; }

/* ---- C: Android frame, Tres Fort inside ---- */
.C .bar { height: 64px; display: flex; align-items: center; gap: 4px; padding: 0 4px 0 4px; }
.C .bar .t { font-size: 22px; font-weight: 500; flex: 1; padding-left: 12px; }
.C .ib { width: 48px; height: 48px; display: grid; place-items: center; color: var(--text); }
.C .tabs { position: absolute; left: 0; right: 0; bottom: 0; height: 92px; background: var(--surface); border-top: 1px solid var(--surface2); display: flex; justify-content: space-around; padding-top: 12px; }
.C .tabs .tb { display: flex; flex-direction: column; align-items: center; gap: 4px; font-size: 12px; font-weight: 600; color: var(--muted); width: 80px; }
.C .tabs .tb .pill { width: 64px; height: 32px; border-radius: 16px; display: grid; place-items: center; }
.C .tabs .tb.on { color: var(--signal); } .C .tabs .tb.on .pill { background: color-mix(in srgb, var(--signal) 14%, transparent); }
.C .start { border-radius: 20px; padding: 10px 22px; }
.C .primary { height: 56px; border-radius: 28px; }
.C .step .b { border-radius: 24px; }
.C .sheet-hint { font-size: 12px; color: var(--muted); }
`;

const status = (dark) => `<div class="status"><span>9:41</span><span class="ic">
<svg width="16" height="14" viewBox="0 0 16 14" fill="currentColor"><path d="M8 13.5L.2 4.3A12.3 12.3 0 0 1 8 1.5c3 0 5.7 1 7.8 2.8z"/></svg>
<svg width="14" height="14" viewBox="0 0 14 14" fill="currentColor"><path d="M14 0v14H0z"/></svg>
<svg width="9" height="15" viewBox="0 0 9 15" fill="currentColor"><rect x="2.5" y="0" width="4" height="2" rx=".5"/><rect x="0" y="1.5" width="9" height="13.5" rx="1.5"/></svg></span></div>`;

const TABS = [['today', 'Today', 'figure.strengthtraining.traditional'], ['plan', 'Plan', 'list.bullet.clipboard'],
  ['activity', 'Activity', 'chart.line.uptrend.xyaxis'], ['group', 'Group', 'person.2.fill']];
const tabs = (o, sel) => `<div class="tabs">${TABS.map(([k, l, g]) => o === 'A'
  ? `<div class="tb ${k === sel ? 'on' : ''}">${icon(g, 26, 1.7)}<span>${l}</span></div>`
  : `<div class="tb ${k === sel ? 'on' : ''}"><span class="pill">${icon(g, 24, 1.8)}</span><span>${l}</span></div>`).join('')}</div>`;

// ---------- Today ----------
function today(o) {
  const nameFont = o === 'B' ? 'font-size:19px;font-weight:600' : 'font:400 27px/1 Bebas,sans-serif;letter-spacing:.01em';
  const head = o === 'A'
    ? `<div class="bar"><span></span><span class="t">Today</span><span class="round">${icon('plus', 22, 2)}</span></div>`
    : o === 'B'
      ? `<div class="bar"><span style="flex:1"></span><span class="ib">${icon('calendar', 24, 1.8)}</span><span class="ib">${mi('more')}</span></div><div class="large">Today</div>`
      : `<div class="bar"><span class="t">Today</span><span class="ib">${icon('calendar', 24, 1.8)}</span><span class="ib">${icon('plus', 24, 2)}</span></div>`;
  const listBg = o === 'B' ? '' : '';
  const heroRow = o === 'B'
    ? `<div style="padding:14px 14px 16px;background:var(--m-pc)"><div style="display:flex;align-items:center"><span style="flex:1;font-size:13px;font-weight:600;color:var(--accent)">Up next · 6:00 PM</span><span style="color:var(--muted)">${mi('more', 20)}</span></div>
       <div style="display:flex;align-items:center;gap:12px;margin-top:8px"><span class="g" style="background:var(--surface)">${icon('figure.strengthtraining.traditional', 18, 2)}</span><div style="flex:1;min-width:0"><div style="${nameFont}">Lower body A</div><div style="font-size:14px;color:var(--muted);margin-top:2px">5 exercises · about 45 min</div></div><span class="start">Start</span></div></div>`
    : `<div class="hero" style="padding:14px 14px 16px"><div style="display:flex;align-items:center"><span class="sec muted" style="flex:1">Up next · 6:00 PM</span><span class="muted">${o === 'A' ? icon('ellipsis', 18, 2.4) : mi('more', 20)}</span></div>
       <div style="display:flex;align-items:center;gap:12px;margin-top:8px"><span class="g" style="background:rgb(255 255 255 / .14);color:#fff">${icon('figure.strengthtraining.traditional', 18, 2)}</span><div style="flex:1;min-width:0"><div style="${nameFont}">Lower body A</div><div style="font-size:14px;font-weight:600;margin-top:3px">5 exercises · about 45 min</div></div><span class="start">Start</span></div></div>`;
  const more = o === 'A' ? icon('ellipsis', 18, 2.4) : mi('more', 20);
  const secLabel = (t, link) => o === 'B'
    ? `<div style="display:flex;justify-content:space-between;align-items:center;margin:22px 2px 8px"><span style="font-size:14px;font-weight:600">${t}</span><span style="font-size:14px;font-weight:600;color:var(--accent)">${link}</span></div>`
    : `<div style="display:flex;justify-content:space-between;align-items:center;margin:24px 0 8px"><span class="sec">${t}</span><span style="font-size:13px;font-weight:600;color:var(--accent);display:flex;gap:4px;align-items:center">${link} ${icon('chevron.right', 11, 3)}</span></div>`;
  const dateLabel = o === 'B' ? `<div style="font-size:14px;font-weight:600;margin:0 2px 8px">Fri, Nov 20</div>` : `<div class="sec" style="margin:6px 0 8px">Fri, Nov 20</div>`;
  const week = [['M', 16, 'rest'], ['T', 17, 'trained'], ['W', 18, 'trained'], ['T', 19, 'rest'], ['F', 20, 'now'], ['S', 21, 'plan'], ['S', 22, 'rest']]
    .map(([l, n, k]) => `<div class="${k === 'now' ? 'now' : ''}"><div class="tw"><i class="${k === 'trained' ? 'trained' : k === 'plan' || k === 'now' ? 'plan' : ''}"></i></div><div class="l">${l}</div><div class="n">${n}</div></div>`).join('');
  return `${status()}${head}<div style="padding:4px 16px 0">${dateLabel}
  <div class="list"${listBg}>
    <div class="row"><span class="g done">${icon('checkmark.circle.fill', 22, 2)}</span><div><div class="t" style="color:var(--muted)">Kettlebell A</div><div class="s">Done · 6 exercises</div></div></div>
    ${heroRow}
    <div class="row"><span class="g">${icon('figure.core.training', 17, 2.2)}</span><div><div class="t">Core</div><div class="s">3 exercises · 8:00 PM</div></div><span class="a"><span>Start</span><span class="muted">${more}</span></span></div>
    ${o === 'B' ? '' : `<div class="row" style="min-height:52px"><span class="g" style="background:none">${icon('plus', 18, 2.4)}</span><div class="t" style="color:var(--accent)">Add to today</div></div>`}
  </div>
  ${secLabel('This week', '2 of 3 done')}
  <div class="${o === 'B' ? 'card' : ''}" style="${o === 'B' ? 'padding:10px 8px 12px' : ''}"><div class="week">${week}</div></div>
  ${secLabel('Coming up', 'Calendar')}
  <div class="list"><div class="up"><div class="d"><div class="w">MON</div><div class="n">23</div></div><span class="g">${icon('figure.soccer', 16, 2.2)}</span><div class="t" style="font-weight:600">Soccer</div></div>
  <div class="up"><div class="d"><div class="w">TUE</div><div class="n">24</div></div><span class="g">${icon('figure.run', 16, 2.2)}</span><div class="t" style="font-weight:600">Easy run · 30 min</div></div></div>
  </div>${o === 'B' ? `<div class="fab">${icon('plus', 22, 2.2)}Add to today</div>` : ''}${tabs(o, 'today')}<div class="gesture"></div>`;
}

// ---------- Lifting runner ----------
function runner(o) {
  const head = o === 'A'
    ? `<div class="bar"><span style="color:var(--accent);display:flex;align-items:center;gap:2px;font-size:17px">${icon('chevron.left', 20, 2.4)}Today</span><span class="t">Lower body A</span><span style="justify-self:end;color:var(--accent);font-size:17px;font-weight:600">Finish</span></div>`
    : `<div class="bar"><span class="ib">${mi('close')}</span><span class="t" style="font-size:20px">Lower body A</span><span style="color:var(--accent);font-weight:600;font-size:15px;padding:0 14px">Finish</span></div>`;
  const nameStyle = o === 'B' ? 'font-size:30px;font-weight:600;line-height:1.1' : 'font:400 46px/1 Bebas,sans-serif;letter-spacing:.01em';
  const cardBg = o === 'B' ? 'background:var(--m-surface-c);border-radius:12px' : 'background:var(--surface);border-radius:14px';
  const bRad = o === 'A' ? '12px' : '24px';
  const logBtn = `<div class="primary" style="background:var(--signal-fill);color:var(--on-signal);display:grid;place-items:center;font-weight:700;font-size:18px;margin-top:18px">Log set 2</div>`;
  return `${status()}${head}<div style="padding:8px 20px 0">
  <div style="display:flex;justify-content:space-between;align-items:center"><span class="${o === 'B' ? '' : 'sec'}" style="${o === 'B' ? 'font-size:14px;font-weight:600;color:var(--muted)' : ''}">Exercise 1 of 5</span><span class="dots"><i class="ok"></i><i class="on"></i><i></i><i></i></span></div>
  <div style="${nameStyle};margin-top:10px">Goblet squat</div>
  <div style="font-size:15px;color:var(--muted);margin-top:6px" class="tab-nums">Set 2 of 4 · target 8 × 53 lb · last time 8 × 48 lb</div>
  <div style="${cardBg};padding:16px 16px 18px;margin-top:18px">
    <div class="step"><span class="b" style="border-radius:${bRad}">${mi('minus')}</span><div class="v"><div class="num">53</div><div class="u">lb</div></div><span class="b" style="border-radius:${bRad}">${icon('plus', 24, 2)}</span></div>
    <div style="height:1px;background:var(--surface2);margin:16px 0"></div>
    <div class="step"><span class="b" style="border-radius:${bRad}">${mi('minus')}</span><div class="v"><div class="num">8</div><div class="u">reps</div></div><span class="b" style="border-radius:${bRad}">${icon('plus', 24, 2)}</span></div>
  </div>
  ${logBtn}
  <div style="display:flex;justify-content:center;gap:28px;margin-top:14px;color:var(--accent);font-weight:600;font-size:15px"><span>Swap</span><span>Skip set</span><span>Notes</span></div>
  <div class="${o === 'B' ? '' : 'sec'}" style="margin:24px 0 8px;${o === 'B' ? 'font-size:14px;font-weight:600' : ''}">Sets</div>
  <div class="list"><div class="row"><span class="g done">${icon('checkmark.circle.fill', 20, 2)}</span><div class="t tab-nums">Set 1 · 8 × 53 lb</div><span class="a" style="color:var(--muted);font-weight:500">Edit</span></div>
  <div class="row"><span class="g" style="background:none;color:var(--signal)">${icon('chevron.right', 16, 2.6)}</span><div class="t tab-nums">Set 2 · 8 × 53 lb</div></div>
  <div class="row"><span class="g" style="background:none;color:var(--dim)">·</span><div class="t tab-nums muted" style="font-weight:500">Sets 3 and 4</div></div></div>
  <div style="margin-top:16px;font-size:14px;color:var(--muted)">Next: Romanian deadlift · 3 × 10</div>
  </div><div class="gesture"></div>`;
}

// ---------- Sign-in (shared) ----------
function signin() {
  const btn = (label, glyph, fill) => `<div style="height:52px;border-radius:26px;display:flex;align-items:center;justify-content:center;gap:12px;font-weight:600;font-size:16px;${fill}">${glyph}${label}</div>`;
  return `${status()}<div style="height:${H - 40}px;display:flex;flex-direction:column;padding:0 28px 40px">
  <div style="flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center">
    ${fort(96)}
    <div class="disp" style="font-size:52px;margin-top:22px">Très Fort</div>
    <div style="font-size:18px;color:var(--muted);margin-top:6px">Everything you train. One plan.</div>
  </div>
  ${btn('Continue with Google', '<span style="width:22px;height:22px;border-radius:11px;border:2px solid currentColor;display:grid;place-items:center;font-size:12px;font-weight:800">G</span>', 'background:var(--surface);color:var(--text);border:1px solid var(--dim)')}
  <div style="height:12px"></div>
  ${btn('Continue with Apple', '<span style="width:22px;height:22px;border-radius:11px;background:currentColor;opacity:.9"></span>', 'background:var(--text);color:var(--bg)')}
  <div style="font-size:13px;color:var(--muted);text-align:center;margin-top:18px;line-height:1.45">Already use Tres Fort on an iPhone? Continue with Apple to keep your plan and history. The real buttons follow Google's and Apple's own button rules.</div>
  </div><div class="gesture"></div>`;
}

const OPTIONS = [
  { key: 'A', title: 'A · Same as the iPhone', blurb: 'The iOS screens carried over: centered titles, the floating tab bar, square buttons. Familiar to anyone who used the iPhone app, but it reads as an iPhone app on Android.' },
  { key: 'B', title: 'B · Material 3 in navy and orange', blurb: 'Android\'s own components: large title, navigation bar with a pill, Add as a floating button, pill buttons, Roboto for names. Feels fully native; the Tres Fort look shows only through color.' },
  { key: 'C', title: 'C · Android frame, Tres Fort inside (recommended)', blurb: 'Android navigation, app bars, pill buttons, back gesture and bottom sheets; inside them the same cards, navy Up next row, Bebas names and section labels as the iPhone. Native to hold, recognisably Tres Fort.' },
];

function page(body, cls, mode) {
  return `<!doctype html><html><head><meta charset="utf-8"><style>:root{${vars(palette[mode])}}${css}</style></head><body class="${cls}">${body}</body></html>`;
}

function loadPlaywright() {
  const require = createRequire(import.meta.url);
  try { return require('playwright'); } catch {}
  const globalRoot = execSync('npm root -g').toString().trim();
  return createRequire(path.join(globalRoot, 'noop.js'))('playwright');
}

mkdirSync(out, { recursive: true });
const { chromium } = loadPlaywright();
const browser = await chromium.launch({ headless: true }).catch(() => chromium.launch({ headless: true, executablePath: '/opt/pw-browsers/chromium' }));
async function shot(name, html) {
  const file = path.join(out, `${name}.html`);
  writeFileSync(file, html);
  const pg = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 2 });
  await pg.goto(pathToFileURL(file).href);
  await pg.evaluate(() => document.fonts.ready);
  const png = path.join(out, `${name}.png`);
  await pg.screenshot({ path: png });
  await pg.close();
  return png;
}

const shots = {};
for (const mode of ['light', 'dark']) {
  shots[`signin-${mode}`] = await shot(`android-signin-${mode}`, page(signin(), mode, mode));
  for (const o of OPTIONS) {
    shots[`${o.key}-today-${mode}`] = await shot(`android-${o.key}-today-${mode}`, page(today(o.key), `${o.key} ${mode}`, mode));
    shots[`${o.key}-runner-${mode}`] = await shot(`android-${o.key}-runner-${mode}`, page(runner(o.key), `${o.key} ${mode}`, mode));
  }
}

const img = (p, cap) => `<figure><img src="${pathToFileURL(p).href}"><figcaption>${cap}</figcaption></figure>`;
const boardCss = `body{margin:0;padding:28px 32px 32px;background:#e9edf2;color:#0f1d2f;font:15px/1.4 Inter,system-ui,sans-serif}
h1{font:400 40px/1 Bebas,sans-serif;margin:0 0 4px}@font-face{font-family:Bebas;src:url('${font('BebasNeue-Regular.ttf')}')}
.lede{color:#525f6f;max-width:1100px;margin:0 0 20px}.band{background:#fdfdfe;border-radius:22px;padding:18px 22px 20px;margin-bottom:16px}
.band h2{margin:0;font-size:19px}.band p{margin:4px 0 14px;color:#525f6f;max-width:1100px}.r{display:flex;gap:22px}
figure{margin:0;width:247px}figure img{width:247px;border-radius:24px;border:1px solid #0002;display:block}figcaption{font-size:12.5px;color:#525f6f;margin-top:6px}`;
const board = (mode) => `<!doctype html><html><head><meta charset="utf-8"><style>${boardCss}</style></head><body>
<h1>Tres Fort on Android · ${mode === 'light' ? 'three looks' : 'dark mode'}</h1>
<p class="lede">Native Kotlin + Jetpack Compose (owner, 2026-11-29). Each look shows Today and the lifting runner with the app's own navy and orange tokens. Fictional data. Sign-in is the same in every look.</p>
${OPTIONS.map((o) => `<div class="band"><h2>${o.title}</h2><p>${o.blurb}</p><div class="r">${img(shots[`${o.key}-today-${mode}`], 'Today')}${img(shots[`${o.key}-runner-${mode}`], 'Lifting')}${o.key === 'C' ? img(shots[`signin-${mode}`], 'Sign in (every look)') : ''}</div></div>`).join('')}
</body></html>`;
for (const mode of ['light', 'dark']) {
  const file = path.join(out, `android-board-${mode}.html`);
  writeFileSync(file, board(mode));
  const pg = await browser.newPage({ viewport: { width: 64 + 3 * 269, height: 600 }, deviceScaleFactor: 2 });
  await pg.goto(pathToFileURL(file).href);
  await pg.evaluate(() => document.fonts.ready);
  await pg.waitForTimeout(300);
  await pg.screenshot({ path: path.join(out, mode === 'light' ? 'android-options.png' : 'android-dark.png'), fullPage: true });
  await pg.close();
}
await browser.close();
console.log(`Wrote Android options to ${out}`);
