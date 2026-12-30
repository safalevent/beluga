import { afterEach, expect, it } from 'vitest';
import type { PageAsk } from '../packages/companion/lib/tinyasr/messages.js';
import { closeSpeech, heardFromPage, speechGone, writeSpeech } from '../packages/companion/lib/tinyasr/engine.js';

/** The phone's TinyASR page can come late, and Android or iOS can take it away: no phrase may wait for ever. */
afterEach(closeSpeech);

it('phrases wait for the page, fail when it goes, and the next one gets a new page', async () => {
  const asked: PageAsk[] = [];
  const ready = (): void => heardFromPage('{"ready":true}', (m) => void asked.push(JSON.parse(m) as PageAsk));
  const first = writeSpeech('AAAA', 'auto', 'tr');
  expect(asked).toEqual([]);
  ready();
  expect(asked).toMatchObject([{ pcm: 'AAAA', language: 'auto', hint: 'tr' }]);
  heardFromPage(JSON.stringify({ id: asked[0]!.id, said: { text: 'Merhaba', language: 'tr' } }), () => {});
  expect(await first).toEqual({ text: 'Merhaba', language: 'tr' });

  // A crash inside it, and the page taken away.
  const crashed = writeSpeech('BBBB', 'tr');
  heardFromPage(JSON.stringify({ id: asked.at(-1)!.id, error: 'unreachable', fatal: true }), () => {});
  await expect(crashed).rejects.toThrow('unreachable');
  const lost = writeSpeech('BBBB', 'tr');
  speechGone();
  await expect(lost).rejects.toThrow();
  const next = writeSpeech('CCCC', 'tr');
  ready();
  heardFromPage(JSON.stringify({ id: asked.at(-1)!.id, said: { text: 'Tamam', language: 'tr' } }), () => {});
  expect((await next).text).toBe('Tamam');
});
