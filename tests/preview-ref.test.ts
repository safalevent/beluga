import { describe, expect, it } from 'vitest';
import { EXPERIMENTS, EXPERIMENT_INFO, experimentOn, withExperiment } from '../src/shared/experiments.js';
import { loopbackUrl, parsePreviewRef, previewTitle } from '../src/shared/preview/ref.js';

describe('a beluga-preview block', () => {
  it('names a component, an export, props over several lines, a stylesheet and a note', () => {
    const ref = parsePreviewRef('src/components/PriceCard.tsx\nexport: PriceCard\nprops: {"plan": "pro",\n  "price": 24}\ncss: src/index.css\nnote: The new card');
    expect(ref).toEqual({ target: { kind: 'component', file: 'src/components/PriceCard.tsx', export: 'PriceCard' }, props: { plan: 'pro', price: 24 }, css: 'src/index.css', note: 'The new card' });
    expect(previewTitle(ref!)).toBe('PriceCard · PriceCard.tsx');
  });

  it('never frames the open web, nor reaches outside the worktree', () => {
    expect(parsePreviewRef('https://example.com')).toBeUndefined();
    expect(loopbackUrl('http://127.0.0.1:3000/')).toBe('http://127.0.0.1:3000/');
    expect(loopbackUrl('http://localhost.evil.com/')).toBeUndefined();
    // Only what the window may frame: http on localhost or 127.0.0.1.
    expect(loopbackUrl('https://localhost:5173/')).toBeUndefined();
    expect(loopbackUrl('http://[::1]:5173/')).toBeUndefined();
    expect(loopbackUrl('file:///etc/passwd')).toBeUndefined();
    expect(parsePreviewRef('../../etc/passwd.js')).toBeUndefined();
    expect(parsePreviewRef('/Users/me/App.tsx')).toBeUndefined();
    expect(parsePreviewRef('README.md')).toBeUndefined();
    expect(parsePreviewRef('src/App.tsx\ncss: ../../secret.css')?.css).toBeUndefined();
  });
});

describe('experiments', () => {
  it('are off until turned on, and keep ids a newer Beluga knows', () => {
    expect(experimentOn([], 'previews')).toBe(false);
    expect(withExperiment(['future'], 'previews', true)).toEqual(['future', 'previews']);
    expect(withExperiment(['future', 'previews'], 'previews', false)).toEqual(['future']);
    for (const id of EXPERIMENTS) expect(EXPERIMENT_INFO[id].changes.length).toBeGreaterThan(0);
  });
});
