import { describe, expect, it } from 'vitest';
import { type MdNode, toAlert } from '../packages/mac/src/components/markdown/md-alerts.js';
import { splitFrontMatter } from '../packages/mac/src/components/markdown/md-frontmatter.js';
import { joinPath, resolveImage, resolveLink } from '../packages/mac/src/components/markdown/md-paths.js';

const text = (value: string): MdNode => ({ type: 'text', value });
const para = (...children: MdNode[]): MdNode => ({ type: 'paragraph', children });
const quote = (...children: MdNode[]): MdNode => ({ type: 'blockquote', children });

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

  it('reads images next to the file, or over https', () => {
    expect(resolveImage('assets/diagram.svg', doc)).toEqual({ kind: 'local', path: 'docs/assets/diagram.svg' });
    expect(resolveImage('../design/sunset.svg', doc)).toEqual({ kind: 'local', path: 'design/sunset.svg' });
    expect(resolveImage('/design/sunset.svg?raw=true', doc)).toEqual({ kind: 'local', path: 'design/sunset.svg' });
    expect(resolveImage('https://img.shields.io/badge/x-y-green.svg', doc)).toEqual({ kind: 'remote', url: 'https://img.shields.io/badge/x-y-green.svg' });
    for (const bad of ['http://tracker.example/p.gif', 'file:///Users/me/a.png', 'data:image/png;base64,AAAA', '../src/server.ts', '', 'javascript:x']) {
      expect(resolveImage(bad, doc)).toEqual({ kind: 'blocked' });
    }
  });
});

describe('GitHub alerts', () => {
  it('turns the quote into a titled callout and keeps the rest', () => {
    const alert = toAlert(quote(para(text('[!WARNING]\nMind the '), { type: 'strong', children: [text('gap')] }), para(text('Second'))));
    expect(alert?.data).toEqual({ hName: 'div', hProperties: { className: ['markdown-alert', 'markdown-alert-warning'] } });
    expect(alert?.children?.[0]).toEqual({ type: 'paragraph', data: { hProperties: { className: ['markdown-alert-title'] } }, children: [text('Warning')] });
    expect(alert?.children?.[1]).toEqual(para(text('Mind the '), { type: 'strong', children: [text('gap')] }));
    expect(alert?.children?.[2]).toEqual(para(text('Second')));
  });
});

describe('front matter', () => {
  it('splits the YAML off the top', () => {
    expect(splitFrontMatter('---\ntitle: Guide\ntags: [a, b]\n---\n# Hi\n')).toEqual({ yaml: 'title: Guide\ntags: [a, b]', body: '# Hi\n', lines: 4 });
    expect(splitFrontMatter('---\na: 1\n...\nbody')).toMatchObject({ yaml: 'a: 1', body: 'body' });
    expect(splitFrontMatter('# No front matter\n---\n')).toEqual({ body: '# No front matter\n---\n', lines: 0 });
    expect(splitFrontMatter('text\n---\na: 1\n---\n').yaml).toBeUndefined();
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

  it('can’t borrow the reader’s classes for anything else', async () => {
    const html = await render('<div class="markdown-alert-danger evil">x</div>\n\n<code class="language-js other">y</code>');
    expect(html).not.toMatch(/markdown-alert|evil|other/);
    expect(html).toContain('<code class="language-js">y</code>');
  });
});

describe('GitHub’s words in the app (issues, PR comments)', async () => {
  const [{ unified }, { default: remarkParse }, { default: remarkRehype }, { toHtml }, { default: remarkGfm }, { GITHUB_REHYPE, TO_HTML }] = await Promise.all([
    import('../packages/mac/node_modules/unified/index.js'),
    import('../packages/mac/node_modules/remark-parse/index.js'),
    import('../packages/mac/node_modules/remark-rehype/index.js'),
    import('../packages/mac/node_modules/hast-util-to-html/index.js'),
    import('../packages/mac/node_modules/remark-gfm/index.js'),
    import('../packages/mac/src/components/markdown/md-pipeline.js'),
  ]);
  const tree = async (md: string) => {
    const proc = unified().use(remarkParse).use(remarkGfm).use(remarkRehype, { ...TO_HTML, allowDangerousHtml: true }).use(GITHUB_REHYPE);
    return proc.run(proc.parse(md));
  };

  it('draws an issue pasted as a whole HTML page, without its page tags or comments', async () => {
    const body = '<html>\n<body>\n<!--StartFragment--><html><head></head><body><h1><span>Bug</span></h1><ul><li><p><strong><span>OS:</span></strong><span> Windows 11</span></p></li></ul><pre><code><span>error creating thread:\nrefusing</span></code></pre><script>alert(1)</script><p onclick="x()">Done</p></body></html><!--EndFragment-->\n</body>\n</html>';
    const html = toHtml(await tree(body));
    expect(html).toContain('<h1><span>Bug</span></h1>');
    expect(html).toContain('<li><p><strong><span>OS:</span></strong><span> Windows 11</span></p></li>');
    expect(html).not.toMatch(/<html|<head|<body|<!--|<script|onclick/i);
    expect(html).toContain('<p>Done</p>');
  });
});
