import { describe, expect, it } from 'vitest';
import { imageSource, keepWindowsPaths, messageImages } from '../packages/mac/src/chat/md-images.js';

/** Images in a chat message's Markdown: files on this Mac by path, web images, and the rest. */
describe('chat Markdown images', () => {
  it('reads a local path, with or without <…>, file:// and spaces', () => {
    expect(imageSource('/Users/k/.context/shot.png')).toEqual({ kind: 'local', path: '/Users/k/.context/shot.png' });
    expect(imageSource('file:///Users/k/a%20b.PNG')).toEqual({ kind: 'local', path: '/Users/k/a b.PNG' });
    expect(imageSource('https://example.com/x.png')).toEqual({ kind: 'remote', url: 'https://example.com/x.png' });
    // Not an image, relative, or another scheme: nothing to show.
    expect(imageSource('/Users/k/notes.md').kind).toBe('other');
    expect(imageSource('shot.png').kind).toBe('other');
    expect(imageSource('javascript:alert(1)').kind).toBe('other');
  });

  it('lists a message’s local images in order, once each, named by their alt text or file', () => {
    const text = [
      '![README preview](</Users/k/.context/readme.png>)',
      '![](/Users/k/.context/pdf.png "title")',
      '![again](/Users/k/.context/readme.png) ![web](https://e.com/a.png)',
      '`![code](/Users/k/no.png)`',
    ].join('\n');
    const images = messageImages(text);
    expect(images.map((i) => [i.local, i.label])).toEqual([
      ['/Users/k/.context/readme.png', 'README preview'],
      ['/Users/k/.context/pdf.png', 'pdf.png'],
    ]);
    expect(images[0]!.href).toBe('local:/Users/k/.context/readme.png');
  });
});

/** A Windows path as an agent writes it: Markdown would take its "\" before punctuation as escapes. */
describe('chat Markdown images on Windows', async () => {
  const [{ unified }, { default: remarkParse }, { default: remarkRehype }, { default: remarkGfm }] = await Promise.all([
    import('../packages/mac/node_modules/unified/index.js'),
    import('../packages/mac/node_modules/remark-parse/index.js'),
    import('../packages/mac/node_modules/remark-rehype/index.js'),
    import('../packages/mac/node_modules/remark-gfm/index.js'),
  ]);
  type Node = { tagName?: string; properties?: Record<string, unknown>; children?: Node[] };
  /** The `src` (or `href`) of each element the chat's renderers are given, as react-markdown hands it over. */
  const targets = async (md: string, tag: 'img' | 'a' = 'img'): Promise<string[]> => {
    const proc = unified().use(remarkParse).use(remarkGfm).use(remarkRehype);
    const out: string[] = [];
    const walk = (n: Node): void => {
      if (n.tagName === tag) out.push(String(n.properties?.[tag === 'img' ? 'src' : 'href'] ?? ''));
      n.children?.forEach(walk);
    };
    walk((await proc.run(proc.parse(md))) as Node);
    return out;
  };
  /** The files the thumbnails ask for. */
  const shown = async (md: string): Promise<string[]> => (await targets(md)).map((src) => { const s = imageSource(src); return s.kind === 'local' ? s.path : s.kind; });

  const SCRATCH = 'C:\\Users\\me\\proj\\.beluga\\scratch\\01-login.png';
  const ODD = 'C:\\Users\\me\\proj\\_out\\-a_b(1)\\!x.png';
  const SPACED = 'C:\\Users\\me\\My Files\\.beluga\\my shot.png';

  it('Markdown alone loses the "\\" before punctuation (what showed "Image no longer here")', async () => {
    expect(await shown(`![login](${SCRATCH})`)).toEqual(['C:\\Users\\me\\proj.beluga\\scratch\\01-login.png']);
  });

  it('asks for the file as written: a dot-folder, names starting with _ - ! and <…> with spaces', async () => {
    expect(await shown(keepWindowsPaths(`![login](${SCRATCH})`))).toEqual([SCRATCH]);
    expect(await shown(keepWindowsPaths(`![odd](<${ODD}>)`))).toEqual([ODD]);
    expect(await shown(keepWindowsPaths(`![shot](<${SPACED}> "title")`))).toEqual([SPACED]);
    expect(await shown(keepWindowsPaths('![unc](\\\\server\\share\\.x\\a.png)'))).toEqual(['\\\\server\\share\\.x\\a.png']);
    // Written with "/": nothing to keep, and it reads as before.
    expect(keepWindowsPaths('![a](C:/Users/me/.beluga/scratch/01.png)')).toBe('![a](C:/Users/me/.beluga/scratch/01.png)');
    expect(await shown('![a](C:/Users/me/.beluga/scratch/01.png)')).toEqual(['C:/Users/me/.beluga/scratch/01.png']);
    // Git Bash's way: a full path here, which the computer it is on reads as its drive (os-path's gitBashToWindows).
    expect(await shown(keepWindowsPaths('![a](/c/Users/me/.beluga/scratch/01.png)'))).toEqual(['/c/Users/me/.beluga/scratch/01.png']);
  });

  it('shows the same paths the lightbox lists, so it steps from one to the next', async () => {
    const text = `Two shots:\n\n![login](${SCRATCH})\n\n![shot](<${SPACED}>) and ![odd](<${ODD}>)`;
    expect(await shown(keepWindowsPaths(text))).toEqual(messageImages(text).map((i) => i.local));
    expect(messageImages(text).map((i) => i.local)).toEqual([SCRATCH, SPACED, ODD]);
  });

  it('leaves code, web addresses, attachments and other paths as they are', () => {
    const same = [
      `\`![code](${SCRATCH})\``,
      `\`\`\`md\n![code](${SCRATCH})\n\`\`\``,
      '![web](https://e.com/a\\.png) [site](https://e.com/x\\_y)',
      '[📎 image 1](klaud-attachment:abc/20261130-1.png)',
      '![mac](/Users/k/.context/a\\_b.png) and a\\_b \\* text',
      'No links here: C:\\Users\\me\\.beluga\\a.png',
    ];
    for (const text of same) expect(keepWindowsPaths(text)).toBe(text);
    // Only the path's own "\" are kept: the words around it still escape as Markdown does.
    expect(keepWindowsPaths(`a\\_b ![x](${SCRATCH}) \`C:\\a\\.b\` [f](C:\\a\\.b\\c.txt)`)).toBe(`a\\_b ![x](${SCRATCH.replace(/\\/g, '\\\\')}) \`C:\\a\\.b\` [f](C:\\\\a\\\\.b\\\\c.txt)`);
  });
});
