// The page a buddy invite link opens for someone without the app. The invite
// code sits after the # of https://tresfort.app/buddy#<code>, which browsers
// never send, so this site, its logs and link previews never see it. The page
// makes no request with it either: only a signed-in app looks a code up.
import { GUIDE_STYLE } from './connect.mjs';
import { APP_STORE_URL, WEB_APP_URL } from './home.mjs';

const STYLE = `main{max-width:620px;padding-top:2.5rem}h1{font-size:clamp(2.1rem,8vw,3rem)}.button{display:inline-block;background:var(--accent);color:#fff;font-weight:650;text-decoration:none;border-radius:12px;padding:.7rem 1.25rem}.button:hover{background:var(--accent-hover);color:#fff}.button.quiet{background:var(--surface);color:var(--accent);box-shadow:inset 0 0 0 1px var(--line)}.button:focus-visible{outline-offset:3px}ol.steps{padding-left:1.4rem}ol.steps li{margin:0 0 1.3rem}ol.steps p{margin:0 0 .6rem}.ways{display:flex;flex-direction:column}.other #iphone{order:1}.other #by-hand{order:2}#code{display:inline-block;white-space:nowrap}[hidden]{display:none!important}`;

export function buddyPage() {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>A buddy invite on Très Fort</title><meta name="description" content="A friend wants to be accountability buddies. Open the invite to see who it’s from.">
<meta name="robots" content="noindex"><meta name="referrer" content="no-referrer">
<meta property="og:title" content="Be my buddy on Très Fort"><meta property="og:description" content="Keep each other going with your workouts. Open the invite to see who it’s from.">
<meta property="og:type" content="website"><meta property="og:url" content="https://tresfort.app/buddy"><meta property="og:image" content="https://tresfort.app/assets/app-icon.png">
<meta name="theme-color" content="#f2f6fb"><style>${GUIDE_STYLE}${STYLE}</style><script src="/assets/buddy.js" defer></script></head><body><a class="skip" href="#main">Skip to the invite</a><header><a href="/">TRÈS FORT <span aria-hidden="true">↗</span></a></header>
<main id="main"><p class="eyebrow">Buddy invite</p><h1>A friend wants to be your buddy</h1>
<p>Très Fort is a free app for planning and recording your training. Buddies see whether each other’s planned workouts got done, and send a push when one is missed.</p>
<p>Opening this page doesn’t send or share anything. You’ll see who invited you before you decide.</p>
<div id="missing" class="summary"><p>This page needs the whole link your friend sent. Tap it again in their message, or ask them to send a new one.</p></div>
<div id="ways" class="ways" hidden>
<section id="iphone"><h2>On an iPhone</h2><ol class="steps">
<li><p>Get Très Fort and come back to this page.</p><a class="button" href="${APP_STORE_URL}">Get the iPhone app</a></li>
<li><p>Open the invite. The App Store can’t carry it over for you. Tapping your friend’s link again works too.</p><a class="button quiet" id="open-app" href="/buddy">Open my invite</a></li>
</ol></section>
<section id="browser"><h2>On Android or a computer</h2><p>Use Buddies in your browser. Sign in or create an account, and the invite opens. This also works on an iPhone where the App Store doesn’t offer the app.</p><p><a class="button" id="open-web" href="${WEB_APP_URL}">Continue in the browser</a></p></section>
<section id="by-hand"><h2>If the invite doesn’t open</h2><p>Update Très Fort, then go to <strong>Buddies → Add a buddy</strong> and enter this code: <code id="code"></code></p><p class="meta">An invite works once and lasts 24 hours. If it has run out, ask your friend for a new one.</p></section>
</div></main><footer><p>© 2026 Nicholas Marks · Très Fort · <a href="/privacy">Privacy policy</a> · <a href="/terms">Terms</a></p></footer></body></html>`;
}
