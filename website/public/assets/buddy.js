// Reads the invite code after the # of a buddy link. It stays on this device
// until the person opens the app or the web app with it.
function showInvite() {
  const code = location.hash.slice(1).replace(/-/g, '').toUpperCase();
  const valid = /^[0-9A-F]{16}$/.test(code);
  document.getElementById('missing').hidden = valid;
  document.getElementById('ways').hidden = !valid;
  if (!valid) return;
  const apple = /iPhone|iPad|iPod/.test(navigator.userAgent)
    || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  document.body.classList.toggle('other', !apple);
  document.getElementById('code').textContent = code.match(/.{4}/g).join('-');
  document.getElementById('open-app').href = 'tresfort://buddy?code=' + code;
  document.getElementById('open-web').href = 'https://app.tresfort.app/#buddies/invite/' + code;
}
showInvite();
addEventListener('hashchange', showInvite);
