import { describe, expect, it } from 'vitest';
import { joinPath, resolveImage, resolveLink } from '../packages/mac/src/components/markdown/md-paths.js';

describe('Markdown links in the reader', () => {
  const doc = 'docs/GUIDE.md';

  it('never climbs out of the share', () => {
    expect(joinPath('docs', '../../etc/passwd')).toBeUndefined();
    expect(joinPath('', '../x.md')).toBeUndefined();
    expect(resolveLink('../../secret.md', doc)).toEqual({ kind: 'blocked' });
    expect(resolveImage('../../../x.png', doc)).toEqual({ kind: 'blocked' });
  });

  it('sends web links to the browser and refuses other schemes', () => {
    expect(resolveLink('https://example.com/a?b#c', doc)).toEqual({ kind: 'external', url: 'https://example.com/a?b#c' });
    expect(resolveLink('mailto:kay@example.com', doc)).toEqual({ kind: 'external', url: 'mailto:kay@example.com' });
    for (const bad of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'file:///etc/passwd', 'data:text/html,<b>', '//evil.example/x', '  ', 'vscode://x']) {
      expect(resolveLink(bad, doc)).toEqual({ kind: 'blocked' });
    }
  });
});

describe('the reader’s HTML (the same plugins the Mac app renders with)', async () => {
  // The Mac app's own packages (its reader is built from them; klaud's terminal UI doesn't use them).
  const [{ unified }, { default: remarkParse }, { default: remarkRehype }, { toHtml }, { REHYPE_PLUGINS, REMARK_PLUGINS, TO_HTML }] = await Promise.all([
    import('../packages/mac/node_modules/unified/index.js'),
    import('../packages/mac/node_modules/remark-parse/index.js'),
    import('../packages/mac/node_modules/remark-rehype/index.js'),
    import('../packages/mac/node_modules/hast-util-to-html/index.js'),
    import('../packages/mac/src/components/markdown/md-pipeline.js'),
  ]);
  const render = async (md: string): Promise<string> => {
    const proc = unified().use(remarkParse).use(REMARK_PLUGINS).use(remarkRehype, { ...TO_HTML, allowDangerousHtml: true }).use(REHYPE_PLUGINS);
    return toHtml(await proc.run(proc.parse(md)));
  };

  it('keeps GitHub’s safe HTML and drops scripts, handlers, styles and frames', async () => {
    const html = await render(
      ['<details><summary>More</summary>\n\nHidden <kbd>⌘</kbd></details>', '', '<script>alert(1)</script>', '<img src="x.png" onerror="alert(1)" alt="x">', '<a href="javascript:alert(1)">bad</a> <iframe src="https://evil.example"></iframe>', '<p style="color:red" onclick="x()">styled</p>'].join('\n'),
    );
    expect(html).toContain('<details><summary>More</summary>');
    expect(html).toContain('<kbd>⌘</kbd>');
    expect(html).not.toMatch(/<script|onerror|onclick|style=|<iframe|javascript:/i);
    expect(html).toContain('<img src="x.png" alt="x">');
  });
});
