import { mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { packFolder } from '../src/plugins/pack.js';
import { placeOfChannel, pluginChannel } from '../src/plugins/team/model.js';
import { ProgramApi } from '../src/plugins/team/program-api.js';
import { readZip, underMarker } from '../src/plugins/unzip.js';

/** A plugin's program and its team's data over HTTP, and a plugin's folder as a zip for a teammate. */

const dirs: string[] = [];
let api: ProgramApi | undefined;
afterEach(() => {
  api?.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const post = async (url: string, token: string, call: string, body: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: unknown }> => {
  const r = await fetch(`${url}/${call}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, ...headers }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
};

describe('a plugin’s program', () => {
  it('calls for its own plugin and project only, and hears what others do', async () => {
    const calls: unknown[] = [];
    api = new ProgramApi({ may: (id) => id === 'cards', waitMs: 2000, call: async (from, name, args) => (calls.push([from.plugin, from.project, name, args]), 'ok') });
    expect(await api.open('other')).toBeUndefined();
    const { url, token } = (await api.open('cards', 'p1'))!;
    expect(await post(url, token, 'shared.set', { args: ['k', 1] })).toEqual({ status: 200, body: { value: 'ok' } });
    expect(calls).toEqual([['cards', 'p1', 'shared.set', ['k', 1]]]);
    expect((await post(url, token, 'people', { project: 'p2' })).status).toBe(403);
    expect((await post(url, 'x'.repeat(43), 'people', {})).status).toBe(401);
    // A web page: it says its origin, or came by another name.
    expect((await post(url, token, 'people', {}, { origin: 'https://evil.example' })).status).toBe(403);
    const named = await new Promise<number>((resolve, reject) => http.get(`${url}/events`, { headers: { host: 'evil.example', authorization: `Bearer ${token}` } }, (r) => resolve(r.statusCode!)).on('error', reject));
    expect(named).toBe(403);

    const events = async (after?: number): Promise<{ next: number; events: unknown[] }> => (await fetch(`${url}/events${after === undefined ? '' : `?after=${after}`}`, { headers: { authorization: `Bearer ${token}` } })).json() as never;
    const { next } = await events();
    const waits = events(next);
    api.hear({ plugin: 'cards', project: 'p2', kind: 'shared', data: { key: 'no' } });
    api.hear({ plugin: 'other', project: 'p1', kind: 'shared', data: { key: 'no' } });
    api.hear({ plugin: 'cards', project: 'p1', kind: 'shared', data: { key: 'k' } });
    expect((await waits).events).toEqual([{ kind: 'shared', project: 'p1', data: { key: 'k' } }]);
    api.closeTokens('cards');
    expect((await post(url, token, 'people', {})).status).toBe(401);
  });
});

describe('a plugin given to a teammate', () => {
  it('is the same files, without its history, links and private files', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-pack-'));
    dirs.push(dir);
    const put = (rel: string, text: string, mode = 0o644): void => {
      mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      writeFileSync(path.join(dir, rel), text, { mode });
    };
    put('beluga-plugin.json', '{"id":"cards","name":"Cards"}');
    put('ui/büro.html', '<p>é</p>'.repeat(500));
    put('run.sh', '#!/bin/sh\n', 0o755);
    put('.env', 'KEY=secret');
    put('.git/config', 'x');
    symlinkSync('/etc/hosts', path.join(dir, 'link'));
    const files = underMarker(readZip(packFolder(dir, 'cards')), 'beluga-plugin.json')!;
    expect(files.map((f) => [f.path, f.executable])).toEqual([['beluga-plugin.json', false], ['run.sh', process.platform !== 'win32' && Boolean(statSync(path.join(dir, 'run.sh')).mode & 0o100)], ['ui/büro.html', false]]);
    expect(files.at(-1)!.data.toString('utf8')).toBe('<p>é</p>'.repeat(500));
  });
});

it('a plugin’s notification says where a click goes', () => {
  const to = { plugin: 'cards', screen: 'board', project: 'p/1 é', ref: 'I-12 & more' };
  expect(placeOfChannel(pluginChannel(to))).toEqual(to);
  expect(placeOfChannel('ws:1')).toBeUndefined();
});
