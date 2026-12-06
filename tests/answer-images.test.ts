import { mkdtempSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { answerImages, shareAnswerImages } from '../src/core/answer-images.js';
import { splitImages } from '../src/shared/attachment-links.js';
import { imageSource, messageImages } from '../packages/mac/src/chat/md-images.js';

/** An agent's pictures, by path on its own computer, reach the people on other computers who read it. */
describe('answer images', () => {
  const setup = () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'answer-images-'));
    const work = path.join(root, 'work');
    const out = path.join(root, 'room');
    mkdirSync(work);
    writeFileSync(path.join(work, 'shot 1.png'), 'png-bytes');
    writeFileSync(path.join(root, 'secret.png'), 'private');
    writeFileSync(path.join(work, 'notes.md'), '# not an image');
    return { root, work, out };
  };

  it('points each picture at a copy others can fetch, once per file, leaving code alone', () => {
    const { work, out } = setup();
    const shot = path.join(work, 'shot 1.png');
    const text = [`Look: ![Login](<${shot}>) and again ![same](<${shot}> "t")`, '`![code](' + shot + ')`', '```', `![fence](<${shot}>)`, '```'].join('\n');
    const res = shareAnswerImages(text, { selfId: 'me', mayShare: () => true, dir: out });
    expect(res.shared).toBe(2);
    const [copy] = readdirSync(out);
    expect(copy).toMatch(/^answer-[0-9a-f]{12}-shot-1\.png$/);
    expect(readFileSync(path.join(out, copy!), 'utf8')).toBe('png-bytes');
    expect(res.text).toContain(`![Login](klaud-attachment:me/${copy})`);
    expect(res.text).toContain(`![same](klaud-attachment:me/${copy} "t")`);
    expect(res.text).toContain('`![code](' + shot + ')`');
    expect(res.text).toContain(`![fence](<${shot}>)`);
  });

  it('keeps what it may not or cannot send as written', () => {
    const { root, work, out } = setup();
    const text = `![a](${path.join(root, 'secret.png')}) ![b](${path.join(work, 'notes.md')}) ![c](${path.join(work, 'gone.png')}) ![d](https://e.com/x.png) ![e](rel.png)`;
    const res = shareAnswerImages(text, { selfId: 'me', mayShare: (real) => real.startsWith(work), dir: out });
    expect(res).toEqual({ text, shared: 0 });
  });

  it('shares a friend’s ask only from your folders, links followed; your own from anywhere; nothing with no readers', () => {
    const { root, work, out } = setup();
    symlinkSync(path.join(root, 'secret.png'), path.join(work, 'link.png'));
    const served: string[][] = [];
    const share = answerImages({ selfId: () => 'me', readers: (ch) => (ch === 'room' ? ['ann'] : []), roots: () => [work], serve: (r) => served.push([...r]), dir: out });
    const secret = `![s](${path.join(root, 'secret.png')}) ![l](${path.join(work, 'link.png')})`;
    expect(share(secret, 'room', 'ann')).toBe(secret);
    expect(served).toEqual([]);
    expect(share(secret, 'room', 'me')).toMatch(/klaud-attachment:me\/answer-/);
    expect(served).toEqual([['ann']]);
    const mine = `![w](${path.join(work, 'shot 1.png')})`;
    expect(share(mine, 'ws:private', 'me')).toBe(mine);
  });

  it('reads on the Mac as a picture in the words, not as a sent image below them', () => {
    const text = 'Cards:\n\n![Round 16](klaud-attachment:peer1/answer-abc-r16.png)';
    expect(imageSource('klaud-attachment:peer1/answer-abc-r16.png')).toEqual({ kind: 'attachment', href: 'klaud-attachment:peer1/answer-abc-r16.png', owner: 'peer1', file: 'answer-abc-r16.png' });
    expect(splitImages(text)).toEqual({ text, images: [] });
    // Someone else's message: its served pictures still show, its paths on this Mac don't.
    expect(messageImages(`${text}\n![x](/Users/k/x.png)`, false).map((i) => i.label)).toEqual(['Round 16']);
  });
});
