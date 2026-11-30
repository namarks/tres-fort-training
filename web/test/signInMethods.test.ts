import { describe, expect, it } from 'vitest';
import { createWithGoogleHref, signInResultFrom, signInRows } from '../src/signInMethods';

describe('Sign-in methods', () => {
  const apple = { provider: 'apple' as const, email: 'a@example.com', created_at: null };
  const google = { provider: 'google' as const, email: 'g@example.com', created_at: 1 };

  it('offers Google to an Apple account only when the site has Google, and never removes Apple', () => {
    expect(signInRows([apple], false)).toEqual([
      { provider: 'apple', name: 'Apple', added: true, email: 'a@example.com', addHref: null, removable: false },
    ]);
    expect(signInRows([apple], true)[1]).toEqual(
      { provider: 'google', name: 'Google', added: false, email: null, addHref: '/auth/google/start?link=1', removable: false },
    );
  });

  it('removes Google only while another sign-in remains, and offers Apple to a Google account', () => {
    expect(signInRows([apple, google], true)[1]!.removable).toBe(true);
    const googleOnly = signInRows([google], true);
    expect(googleOnly[0]).toMatchObject({ provider: 'apple', added: false, addHref: '/auth/apple/start?link=1' });
    expect(googleOnly[1]).toMatchObject({ provider: 'google', added: true, removable: false });
    // A linked Google still shows if the site later stops offering it.
    expect(signInRows([apple, google], false)).toHaveLength(2);
  });

  it('reads what a provider return says', () => {
    expect(signInResultFrom('#settings/sign-in?linked=google')).toMatchObject({ kind: 'done' });
    expect(signInResultFrom('#settings/sign-in?linked=apple')!.text).toContain('iPhone');
    expect(signInResultFrom('#settings/sign-in?link=in_use')).toMatchObject({ kind: 'error', text: expect.stringContaining('another Très Fort account') });
    expect(signInResultFrom('#settings/sign-in?link=<script>')).toEqual(signInResultFrom('#settings/sign-in?link=failed'));
    expect(signInResultFrom('#settings/sign-in?linked=garmin')).toBeNull();
    expect(signInResultFrom('#settings/sign-in')).toBeNull();
    expect(signInResultFrom('#settings/connections?link=failed')).toBeNull();
  });

  it('keeps where sign-in was going when making a new Google account', () => {
    expect(createWithGoogleHref(null)).toBe('/auth/google/start?create=1');
    expect(createWithGoogleHref('/#block')).toBe('/auth/google/start?create=1&return=%2F%23block');
    expect(createWithGoogleHref(`/coach/authorize?request=${'ab'.repeat(32)}`))
      .toBe(`/auth/google/start?create=1&return=${encodeURIComponent(`/coach/authorize?request=${'ab'.repeat(32)}`)}`);
  });
});
