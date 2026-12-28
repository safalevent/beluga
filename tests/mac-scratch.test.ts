import { describe, expect, it } from 'vitest';
import { HTML_SANDBOX, hasRenderedLook, hasText, isHtmlFile } from '../packages/mac/src/views/reader/reader-model.js';

/** The Scratch tab's small decisions: how long ago, what a file is, which one to show. */
describe('Scratch tab model', () => {
  it('draws a web page in a sandbox with nothing allowed (no scripts, no same origin), and keeps its source a click away', () => {
    expect(isHtmlFile('.beluga/scratch/report.html')).toBe(true);
    expect(isHtmlFile('a.htm')).toBe(true);
    expect(isHtmlFile('a.xhtml.txt')).toBe(false);
    expect(HTML_SANDBOX).toBe('');
    expect(hasRenderedLook('report.html')).toBe(true);
    expect(hasRenderedLook('notes.md')).toBe(true);
    expect(hasRenderedLook('run.log')).toBe(false);
    // Still text: it can be copied, searched and shown as source.
    expect(hasText({ path: 'report.html', content: '<p>hi</p>' })).toBe(true);
  });
});
