import { describe, expect, it } from 'vitest';
import { HTML_SANDBOX, hasRenderedLook, hasText, isHtmlFile } from '../packages/mac/src/views/reader/reader-model.js';
import { scratchPlace } from '../packages/mac/src/layout/panel/scratch-model.js';

/** The Scratch tab's small decisions: how long ago, what a file is, which one to show. */
describe('Scratch tab model', () => {
  const roots = ['.klaud/scratch', '.context'];
  it('says which shown folder a file is in, the folders under it, and its name', () => {
    expect(scratchPlace('.klaud/scratch/shots/a.png', roots)).toEqual({ root: '.klaud/scratch', dir: 'shots', name: 'a.png' });
    expect(scratchPlace('.context/b.png', roots)).toEqual({ root: '.context', dir: '', name: 'b.png' });
    expect(scratchPlace('.context/x/y/c.md', roots)).toEqual({ root: '.context', dir: 'x/y', name: 'c.md' });
  });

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
