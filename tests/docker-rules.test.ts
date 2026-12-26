import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { rememberedRule } from '../src/shared/docker-choice.js';
import type { Inspected } from '../src/workspaces/docker.js';
import { fates } from '../src/workspaces/docker-leave.js';
import { type DockerLink, type JudgeInput, judge } from '../src/workspaces/docker-rules.js';
import { seenByProject, troubleOf } from '../src/workspaces/docker-seen.js';
import { DockerWatch } from '../src/workspaces/docker-watch.js';

const W = path.resolve('/w/app/fix-login');
const at = Date.parse('2026-12-01T00:00:00Z');
const container = (id: string, labels: Record<string, string> = {}, over: Partial<Inspected> = {}): Inspected => ({ Id: id.padEnd(64, '0'), Name: `/${id}`, Created: '2026-12-02T00:00:00Z', Config: { Image: 'postgres', Labels: labels }, State: { Running: true }, NetworkSettings: { Ports: { '5432/tcp': [{ HostPort: '5432' }] } }, ...over });
const compose = (project: string, service: string, dir = W) => ({ 'com.docker.compose.project': project, 'com.docker.compose.service': service, 'com.docker.compose.project.working_dir': dir });
const link = (chat: string, role: DockerLink['role'], how: DockerLink['how'] = 'command'): DockerLink => ({ chat, role, how, at });
const input = (containers: Inspected[], over: Partial<JudgeInput> = {}): JudgeInput => ({ place: { id: 'me', name: 'Fix login', dir: W, createdAt: at }, containers, links: () => [], others: [{ id: 'b', name: 'Other chat', createdAt: at }], connected: new Map(), ...over });
const standings = (i: JudgeInput) => judge(i).map((c) => [c.standing, c.fate.archive, c.fate.delete]);

describe('what happens to a chat’s containers when it goes (BLG-1839)', () => {
  it('stops or removes only what is the chat’s alone; anything shared or not sure stays', () => {
    const db = container('db', compose('fix-login', 'db'));
    expect(standings(input([db]))).toEqual([['own', 'stop', 'remove']]);
    const kept = (standing: string) => [[standing, 'keep', 'keep']];
    expect(standings(input([db], { links: () => [link('b', 'uses')] }))).toEqual(kept('shared'));
    expect(standings(input([db], { connected: new Map([[5432, ['Other chat']]]) }))).toEqual(kept('shared'));
    // Supabase, or a compose file with a name: of its own: one stack for every worktree.
    expect(standings(input([container('sb', { 'com.docker.compose.project': 'app', 'com.supabase.cli.workdir': W })]))).toEqual(kept('shared'));
    const plain = container('pg');
    expect(standings(input([plain], { links: () => [link('me', 'made')] }))).toEqual([['own', 'stop', 'remove']]);
    expect(standings(input([plain], { links: () => [link('me', 'uses')] }))).toEqual(kept('shared'));
    expect(standings(input([plain], { links: () => [link('me', 'made', 'maybe'), link('gone', 'made', 'maybe')] }))).toEqual(kept('unknown'));
    // Not this chat's at all: not even listed. A chat that is gone counts for nobody.
    expect(judge(input([plain]))).toEqual([]);
    expect(standings(input([db], { links: () => [link('gone', 'uses')] }))).toEqual([['own', 'stop', 'remove']]);
  });

  it('remembers the picks for the project, and a service that always stays', () => {
    const list = [container('db', compose('fix-login', 'db')), container('web', compose('fix-login', 'web'))];
    const rule = rememberedRule(undefined, [{ key: 'db', fate: 'keep' }, { key: 'web', fate: 'remove' }], 'archive');
    expect(rule).toEqual({ archive: 'remove', keep: ['db'] });
    const judged = judge(input(list, { rule }));
    expect(fates(judged, 'archive').map((f) => f.fate)).toEqual(['keep', 'remove']);
    expect(fates(judged, 'delete', { containers: { [judged[0]!.id]: 'stop' }, volumes: [] }).map((f) => f.fate)).toEqual(['stop', 'remove']);
    expect(rememberedRule(rule, [{ key: 'db', fate: 'stop' }], 'archive')).toEqual({ archive: 'stop' });
    expect(rememberedRule(rule, [{ key: 'db', fate: 'keep' }], 'delete')).toEqual({ archive: 'remove', delete: 'keep', keep: ['db'] });
  });
});

describe('which chat made it (BLG-1838)', () => {
  const run = (id: string, command: string) => ({ id, tool: 'Bash', status: 'running' as const, input: { command } });
  it('is the one whose command was running, and nobody for sure when two were', async () => {
    let now = at;
    const watch = new DockerWatch({ file: path.join(mkdtempSync(path.join(os.tmpdir(), 'docker-')), 'docker.json'), places: () => [], now: () => now });
    const made = async (name: string) => {
      await watch.heard({ Type: 'volume', Action: 'create', Actor: { ID: name } });
      return watch.linksOf('volume', name).map((l) => [l.chat, l.how]);
    };
    watch.noteStep('x', run('0', 'git status && docker ps'));
    expect(await made('before')).toEqual([]);
    watch.noteStep('a', run('1', 'cd api && FOO=1 docker compose -f dev.yml up -d'));
    expect(await made('one')).toEqual([['a', 'command']]);
    watch.noteStep('b', run('2', 'docker run -d postgres'));
    expect(await made('two')).toEqual([['a', 'maybe'], ['b', 'maybe']]);
    watch.noteStep('a', { ...run('1', 'docker compose up -d'), status: 'done' });
    now += 60_000;
    expect(await made('three')).toEqual([['b', 'command']]);
    await watch.heard({ Type: 'volume', Action: 'destroy', Actor: { ID: 'three' } });
    expect(watch.linksOf('volume', 'three')).toEqual([]);
  });
});

describe('what the Docker tab shows of a project (BLG-1840)', () => {
  it('says what is wrong, and nothing about a container that was stopped', () => {
    const trouble = (state: Inspected['State'], restarts = 0) => troubleOf({ State: state, RestartCount: restarts }, at);
    const error = 'driver failed programming external connectivity: Bind for 0.0.0.0:5432 failed: port is already allocated';
    expect(trouble({ Running: false, Status: 'created', Error: error })).toContain('5432');
    expect(trouble({ Running: false, Status: 'exited', OOMKilled: true, ExitCode: 137 })).toContain('memory');
    expect(trouble({ Running: true, Status: 'running', StartedAt: new Date(at - 1_000).toISOString() }, 5)).toContain('crashing');
    expect(trouble({ Running: true, Status: 'running', StartedAt: new Date(at - 600_000).toISOString() }, 5)).toBeUndefined();
    expect(trouble({ Running: false, Status: 'exited', ExitCode: 143 })).toBeUndefined();
    expect(trouble({ Running: false, Status: 'exited', ExitCode: 1 })).toContain('exit code 1');
  });

  it('keeps a deleted chat’s containers with its project, other projects apart, and never an environment', () => {
    const under = path.resolve('/w/app');
    const gone = container('old', compose('gone', 'db', path.join(under, 'gone')), { Config: { Image: 'postgres', Labels: compose('gone', 'db', path.join(under, 'gone')), Env: ['PASSWORD=hunter2'] } as Inspected['Config'] });
    const places = [{ key: 'p', main: path.resolve('/code/app'), worktrees: under, chats: [{ id: 'me', name: 'Fix login', dir: W, archived: false }] }, { key: 'q', main: path.resolve('/code/other'), chats: [] }];
    const seen = seenByProject([gone, container('db', compose('fix-login', 'db')), container('stray')], places, () => [], at);
    expect(Object.keys(seen)).toEqual(['p']);
    expect(seen.p!.map((c) => [c.stack, c.chats.map((x) => x.id), c.from])).toEqual([['fix-login', ['me'], undefined], ['gone', [], 'from a deleted chat']]);
    expect(JSON.stringify(seen)).not.toContain('hunter2');
  });
});
