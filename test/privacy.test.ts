import { describe, expect, it } from 'vitest';
import { privacyRoutes } from '../src/routes/privacy';
import { privacyPage } from '../website/privacy.mjs';

describe('public privacy policy', () => {
  it('distinguishes manual sports from older shared notes and recorded runs', () => {
    const policy = privacyPage();
    expect(policy).toContain('notes on older or basic activity entries');
    expect(policy).toContain('stay out of group summaries and Intervals.icu copies');
    expect(policy).toContain('average heart rate and calories when provided');
    expect(policy).toContain('leaves the copy in Intervals.icu');
  });

  it('serves the shared policy without an account, database, or provider credentials', async () => {
    const response = await privacyRoutes.request('/privacy');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/html');
    const policy = await response.text();
    expect(policy).toBe(privacyPage({ appHost: true }));
    expect(policy).toContain('while the screen is locked');
    expect(policy).toContain('footfall timings');
    expect(policy).toContain('heart-rate recovery');
  });
});
