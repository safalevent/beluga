import { describe, expect, it } from 'vitest';
import { BELUGA_COMMAND_NAMES, leadingCommand } from '../packages/mac/src/chat/command-chip.js';

const names = new Set([...BELUGA_COMMAND_NAMES, 'frontend-design', 'supabase:migrate', 'review']);

describe('a command or skill picked from the / list shows as a chip (BLG-1187)', () => {
  it('a known name at the start, then a space, is a chip over its words and the space', () => {
    expect(leadingCommand('/frontend-design make it pop', names)).toEqual({ raw: '/frontend-design ', name: 'frontend-design' });
    expect(leadingCommand('/supabase:migrate ', names)).toEqual({ raw: '/supabase:migrate ', name: 'supabase:migrate' });
    expect(leadingCommand('/invite @ata', names)).toEqual({ raw: '/invite ', name: 'invite' });
  });

  it('a skill that shares a Beluga command name, written "//", is a chip too', () => {
    expect(leadingCommand('//review ', names)).toEqual({ raw: '//review ', name: 'review' });
  });

  it('still typing, an unknown name, or not at the start: plain words', () => {
    expect(leadingCommand('/frontend-des', names)).toBeUndefined();
    expect(leadingCommand('/frontend-design', names)).toBeUndefined();
    expect(leadingCommand('/nothing-here ', names)).toBeUndefined();
    expect(leadingCommand('use /frontend-design ', names)).toBeUndefined();
    expect(leadingCommand('/ frontend-design ', names)).toBeUndefined();
  });
});
