import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { buddyInviteLink } from '../../src/buddies';
import { APP_STORE_URL } from '../src/connections';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

describe('The page a buddy link opens without the app', () => {
  it('uses a host that App Store versions before 1.2 do not claim', () => {
    const link = new URL(buddyInviteLink('1234567890ABCDEF'));
    expect(link.host + link.pathname).toBe('app.tresfort.app/buddy');
    expect(link.search).toBe('');
    const association = JSON.parse(read('../public/.well-known/apple-app-site-association'));
    expect(association.applinks.details).toHaveLength(1);
    expect(association.applinks.details[0].appIDs).toEqual(['8BA2RY6RCA.com.nmarkspdx.tresfort']);
    expect(association.applinks.details[0].components.map((component: { '/': string }) => component['/'])).toEqual(['/buddy']);
    expect(read('../../ios/TresFort/TresFort.entitlements')).toContain('applinks:app.tresfort.app');
    expect(read('../../website/public/.well-known/apple-app-site-association')).not.toContain('/buddy');
    expect(read('../public/_headers')).toMatch(/\/\.well-known\/apple-app-site-association\n {2}Content-Type: application\/json/);
  });

  it('explains the invite without the site ever seeing its code', () => {
    const page = read('../public/buddy.html');
    expect(page).toContain('doesn’t send or share anything');
    expect(page).toContain('App Store can’t carry it over');
    expect(page).toContain('lasts 7 days');
    expect(page).toContain(APP_STORE_URL);
    expect(page.match(/<script[^>]*>/g)).toEqual(['<script src="/assets/buddy.js" defer>']);

    const script = read('../public/assets/buddy.js');
    expect(script).not.toMatch(/fetch|XMLHttpRequest|sendBeacon|cookie|Storage/);
    type Node = { hidden?: boolean; href?: string; textContent?: string };
    const open = (hash: string, userAgent: string) => {
      const nodes: Record<string, Node> = {};
      let other = false;
      runInNewContext(script, {
        location: { hash }, navigator: { userAgent, maxTouchPoints: 0 }, addEventListener() {},
        document: { getElementById: (id: string) => nodes[id] ??= {},
          body: { classList: { toggle: (_: string, on: boolean) => { other = on; } } } },
      });
      return { nodes, other };
    };
    const phone = open('#1234-5678-90ab-cdef', 'iPhone');
    expect(phone.nodes.missing!.hidden).toBe(true);
    expect(phone.nodes.ways!.hidden).toBe(false);
    expect(phone.nodes.code!.textContent).toBe('1234-5678-90AB-CDEF');
    expect(phone.nodes['open-app']!.href).toBe('tresfort://buddy?code=1234567890ABCDEF');
    expect(phone.nodes['open-web']!.href).toBe('/#buddies/invite/1234567890ABCDEF');
    expect(phone.other).toBe(false);
    expect(open('#1234567890ABCDEF', 'Android').other).toBe(true);
    for (const hash of ['', '#1234', '#javascript:alert(1)', '#1234567890ABCDEF0']) {
      const broken = open(hash, 'iPhone');
      expect(broken.nodes.ways!.hidden).toBe(true);
      expect(broken.nodes['open-app']).toBeUndefined();
    }
  });
});
