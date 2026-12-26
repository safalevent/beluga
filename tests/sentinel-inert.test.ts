import { describe, expect, it } from 'vitest';
import { INERT_MAX, inertText } from '../src/core/sentinel/inert.js';

/** Another person's report, shown where an own agent's is: nothing in it may act (src/core/sentinel/inert.ts). */
describe('inertText', () => {
  it.each(['```beluga-view', '- ```beluga-view', '1. ~~~~ beluga-code', '> > ```beluga&#45;view', '```beluga\\-view', '``` mermaid', '```Beluga-View {"a":1}', '```beluga-view ~~~', '~~~beluga-view ```', '``` ```beluga-view', '```beluga-view\r{}\r```'])('no block of Beluga’s survives: %s', (line) => {
    const got = inertText(`x\n${line}\n{"source": {"kind": "file"}}\n\`\`\``);
    // No line opens a block with a kind of its own, however the line ends.
    expect(got.split(/\r\n?|\n/).filter((l) => /(`{3,}|~{3,})(?![`~])\s*[^\s`~]/.test(l))).toEqual([]);
    expect(got).toContain('{"source"');
  });

  it('no picture and no HTML; words, code and links stay as they are', () => {
    expect(inertText('!![a](/etc/y.png) ![a[b]](/etc/x.png) <img src=/etc/x> > [r]: /etc/x')).not.toMatch(/!\[|<img/);
    const plain = '# Two went live\n\n- **a** [b](https://c.example) <https://d.example>\n\n```ts\nconst a = 1 < 2;\n```';
    expect(inertText(plain)).toBe(plain);
  });

  it('is one pass, whatever is in it', () => {
    for (const bit of ['!', '![', '[\n', '<img ', '```', '`'.repeat(3) + 'x ']) expect(inertText(bit.repeat(400_000)).length).toBeLessThan(INERT_MAX * 5);
  }, 5_000);
});
