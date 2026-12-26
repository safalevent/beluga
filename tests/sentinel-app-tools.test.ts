import { describe, expect, it, vi } from 'vitest';
import type { ExternalToolDef } from '../src/external/adapters/mcp-tools.js';
import { withDiscovery } from '../src/external/adapters/tools/discover.js';
import { insideTool, looksOnly } from '../src/external/domain/inside.js';
import { EXTERNAL_TOOLS, TOOL_ACCESS } from '../src/external/domain/tools.js';
import { ExternalService } from '../src/external/service.js';
import { runAsAsker } from '../src/core/client-context.js';
import { botChannel } from '../src/core/sentinel/bot.js';
import { brief, setup, until } from './sentinel-fakes.js';

/** A sentinel works on Beluga itself (docs/sentinel-bots.md): which tools, and who is asked. */

const ran = vi.fn();
const def = (name: ExternalToolDef['name'], description: string): ExternalToolDef => ({ name, description, inputSchema: {}, resolve: () => ({ target: '', inScope: true, wants: description }), run: (args) => (ran(name, args), { ok: name }) });
const DEFS = [def('session_set_prefs', 'change your Beluga settings, like the dark theme'), def('git_commit_show', 'a commit and what it changed')];
const service = () => new ExternalService({ inside: { all: withDiscovery([], DEFS), looks: withDiscovery([], DEFS.filter((d) => looksOnly(d.name))) } });

describe('Beluga itself in a sentinel’s hands', () => {
  it('finds a tool in plain words, and a risky one waits for your card', async () => {
    const cards: string[] = [];
    let answer: 'yes' | 'no' = 'no';
    const app = service().insideTools({ id: 'sentinel:s', name: 'Wobbly Bob', may: 'full' }, async (title) => (cards.push(title), answer));
    expect(await app.find('dark theme')).toContain('session_set_prefs');
    expect(await app.call('session_set_prefs', {})).toMatchObject({ failed: true });
    expect(ran).not.toHaveBeenCalled();
    answer = 'yes';
    expect(await app.call('session_set_prefs', {})).toMatchObject({ failed: false });
    expect(cards[0]).toContain('Wobbly Bob wants to change your Beluga settings');
  });

  it('one that only looks finds and calls nothing that changes', async () => {
    const app = service().insideTools({ id: 'sentinel:s', name: 'Bob', may: 'looks' }, async () => 'yes');
    expect(await app.find('settings dark theme')).not.toContain('session_set_prefs');
    expect(await app.call('session_set_prefs', {})).toMatchObject({ failed: true });
  });

  it('starts no agent and reaches nobody through it, and gets no second way to its own tools', () => {
    const inside = EXTERNAL_TOOLS.filter(insideTool);
    expect(inside.filter((n) => ['launch_or_send', 'reach_people'].includes(TOOL_ACCESS[n]) || /sentinel|dashboard|^(task|plan|board|beluga)_|autopilot|approv/.test(n))).toEqual([]);
    expect(inside.length).toBeGreaterThan(200);
  });

  it('you ask: all of it; it thinks by itself: only looks; a factory member’s has none', async () => {
    const s = setup();
    const made = s.sentinels.create(brief);
    expect(s.sentinels.forRun(botChannel(made.id), 'p-me')!.app).toMatchObject({ may: 'full', channel: botChannel(made.id) });
    s.sentinels.pause(made.id, false);
    s.sentinels.think(made.id);
    await until(() => s.asked.length === 1);
    expect(s.sentinels.forRun(s.asked[0]!.channel, 'p-me')!.app).toMatchObject({ may: 'looks' });
    const theirs = runAsAsker({ id: 'mia', name: 'Mia', kind: 'member' } as never, () => s.sentinels.create(brief));
    expect(theirs.askedBy).toBeTruthy();
    expect(s.sentinels.forRun(botChannel(theirs.id), 'p-me')!.app).toBeUndefined();
  });
});
