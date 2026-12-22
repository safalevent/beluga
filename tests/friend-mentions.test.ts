import { describe, expect, it } from 'vitest';

/** "@mia send me a screenshot of your desktop": friends on the network, tagged by name in a message to your Claude. */

describe('@ata is Ata, @claude:ata is Ata’s Claude', () => {
  it('tells the two apart, never in code', async () => {
    const { personMentions, claudeMentions } = await import('../src/core/person-mentions.js');
    const friends = [
      { peerId: 'a1', name: 'ata' },
      { peerId: 'm1', name: 'Mia Chen' },
    ];
    expect(personMentions('@ata can you look? cc @MiaChen', friends).map((f) => f.name)).toEqual(['ata', 'Mia Chen']);
    expect(personMentions('@claude:ata run the tests', friends)).toEqual([]);
    expect(claudeMentions('@claude:ata run the tests, and tell @MiaChen', friends).map((f) => f.name)).toEqual(['ata']);
    expect(personMentions('see `@ata` in the docs\n```\n@ata\n```', friends)).toEqual([]);
    expect(personMentions('@claude fix it', friends)).toEqual([]);
  });
});
