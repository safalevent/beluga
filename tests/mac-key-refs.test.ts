import { describe, expect, it } from 'vitest';

const MODULE = '../packages/mac/src/chat/key-refs.js';
const { linkKeyRefs } = (await import(MODULE)) as { linkKeyRefs: (markdown: string, names: ReadonlySet<string>) => string };
const link = (text: string): string => linkKeyRefs(text, new Set(['SECRET']));
const CHIP = '[SECRET](beluga-key:SECRET)';

describe('linkKeyRefs', () => {
  it('links a key beside an attachment, a link or inline code', () => {
    const image = '[📎 image 1 (png, 16K)](klaud-attachment:me/a.png)';
    expect(link(`${image} $SECRET here`)).toBe(`${image} ${CHIP} here`);
    expect(link('$SECRET for [docs](https://a.b/c_(d)) and `npm run` $SECRET')).toBe(`${CHIP} for [docs](https://a.b/c_(d)) and \`npm run\` ${CHIP}`);
  });

  it('leaves a key inside code or a link, and an unknown name, as written', () => {
    for (const text of ['`echo $SECRET`', '``a ` $SECRET``', '[use [the] $SECRET](https://a.b)', '[x](https://a.b?k=$SECRET)', '```sh\necho $SECRET\n```', '$OTHER']) expect(link(text)).toBe(text);
  });
});
