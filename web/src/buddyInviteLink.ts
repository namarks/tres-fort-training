import { safeStore } from './connections';
import { normalizedBuddyCode } from './useBuddies';

const KEY = 'tf.buddy.invite';
let held: string | null = null;

/** `#buddies/invite/<code>` opens a friend's invite. The code comes out of the
 * address at once and waits in this tab, including through the sign-in
 * redirect, until the member answers it or closes it. */
export function takeBuddyInvite(): string | null {
  const store = safeStore('session');
  const arrived = /^#buddies\/invite\/([^/?]+)$/.exec(window.location.hash);
  if (!arrived) {
    try { held = normalizedBuddyCode(store?.getItem(KEY) ?? held ?? ''); } catch { /* Keep this page's own copy. */ }
    return held;
  }
  window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}#buddies/ask`);
  held = normalizedBuddyCode(arrived[1]!);
  try {
    if (held) store?.setItem(KEY, held);
    else store?.removeItem(KEY);
  } catch { /* A browser without storage keeps it for this page only. */ }
  return held;
}

export function forgetBuddyInvite(): void {
  held = null;
  try { safeStore('session')?.removeItem(KEY); } catch { /* Nothing was stored. */ }
}
