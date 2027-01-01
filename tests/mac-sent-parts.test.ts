import { describe, expect, it } from 'vitest';
import { sentParts } from '../packages/mac/src/chat/sent-parts.js';
import { withStarters } from '../src/shared/starters.js';

const link = (n: number, scheme = 'beluga'): string => `[📎 image ${n} (png, 4K)](${scheme}-attachment:me/shot-${n}.png)`;

describe('a sent message opened to edit', () => {
  it('keeps every part, apart from the words, and they make the same message again', () => {
    const paste = 'Pasted text (200 lines, 9 KB), in the file below. Its first 5 lines:\n```text\none\n\ntwo\n```\n`/home/me/pastes/pasted-1.txt`';
    const body = `see ${link(1)} here\n\n${link(2, 'klaud')} ${link(3)}\n\n\`/tmp/a b.pdf\`\n\`/tmp/shots/\`\n\n${paste}`;
    const sent = withStarters(body, [{ title: 'No test', body: 'Only run what changed' }]);
    const p = sentParts(sent);
    expect(p).toMatchObject({ words: `see ${link(1)} here`, images: [link(2, 'klaud'), link(3)], files: ['/tmp/a b.pdf', '/tmp/shots/'], pastes: [paste] });
    expect([p.words, p.images.join(' '), p.files.map((f) => `\`${f}\``).join('\n'), ...p.pastes].join('\n\n') + p.starters).toBe(sent);
  });

  it('leaves code in your words alone', () => {
    const text = 'run this\n\n`npm test`';
    expect(sentParts(text)).toEqual({ words: text, images: [], files: [], pastes: [], starters: '' });
  });
});
