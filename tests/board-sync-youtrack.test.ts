import { describe, expect, it } from 'vitest';
import type { FetchLike, IssueFields } from '../src/core/board/sync/provider.js';
import { YouTrackProvider } from '../src/core/board/sync/youtrack.js';
import { type ProjectField, customFieldsFor, pickFields, stateForYouTrack, statusFromYouTrack } from '../src/core/board/sync/youtrack-fields.js';
import { youTrackKey, youTrackProblem, youTrackSite } from '../src/shared/tracker-keys.js';

/** Two-way sync with YouTrack (BLG-1943): addresses, a project's own fields, and a fake YouTrack. */

const TOKEN = `perm-${'aB3='.repeat(12)}.x`;
const KEY = youTrackKey({ site: 'https://tracker.acme.dev/youtrack/issues', token: TOKEN });

type Json = Record<string, unknown>;
interface Tag { id: string; name: string; readSharingSettings: { permittedGroups: Array<{ id: string }> } }

const field = ($type: string, name: string, type: string, values?: Json[], canBeEmpty = true): Json => ({ $type, canBeEmpty, field: { name, fieldType: { id: type } }, ...(values ? { bundle: { values } } : {}) });
const FIELDS = [
  field('StateProjectCustomField', 'State', 'state[1]', [{ name: 'Fixed', isResolved: true, ordinal: 3 }, { name: 'Open', ordinal: 1 }, { name: 'In Progress', ordinal: 2 }, { name: 'Review old', archived: true, ordinal: 0 }], false),
  field('EnumProjectCustomField', 'Priority', 'enum[1]', [{ name: 'Show-stopper' }, { name: 'Critical' }, { name: 'Normal' }], false),
];

function fakeYouTrack(opts: { status?: number; refuseFields?: boolean; downAfterCreate?: boolean } = {}) {
  const sent: Array<{ method: string; path: string; body?: Json }> = [];
  const mine: Tag = { id: 'g-private', name: 'later', readSharingSettings: { permittedGroups: [] } };
  const old: Tag = { id: 'g-old', name: 'old', readSharingSettings: { permittedGroups: [{ id: 'team' }] } };
  const tags = [mine, old];
  const issue: Json & { tags: Tag[] } = { id: '2-1', idReadable: 'PLAT-1', summary: 'One', description: null, updated: 5_000, tags: [mine, old], parent: { issues: [] }, customFields: [{ name: 'State', $type: 'StateIssueCustomField', value: { name: 'Open', isResolved: false } }] };
  const reply = (status: number, data?: unknown) => ({ status, headers: { get: () => null }, json: async () => data });
  const fetch: FetchLike = async (url, init) => {
    const u = new URL(url);
    const path = u.pathname.replace('/youtrack/api', '');
    const body = init.body ? (JSON.parse(init.body) as Json) : undefined;
    sent.push({ method: init.method, path, ...(body ? { body } : {}) });
    if (opts.status) return reply(opts.status, { error: TOKEN });
    if (opts.downAfterCreate && path.startsWith('/issues/')) return reply(429, {});
    if (path === '/users/me') return reply(200, { id: '1-1', guest: false });
    if (path.endsWith('/team/users')) return reply(200, [{ id: '1-1', fullName: 'Me' }, { id: '1-2', fullName: 'Ata' }, { id: '1-3', fullName: 'Gone', banned: true }]);
    if (path.endsWith('/customFields')) return reply(200, FIELDS);
    if (path === '/admin/projects/0-1') return reply(200, { shortName: 'PLAT', team: { id: 'team' } });
    if (path === '/tags' && init.method === 'GET') return reply(200, tags);
    if (path === '/tags') {
      const made = { id: `g-${tags.length}`, name: body!.name as string, readSharingSettings: body!.readSharingSettings as Tag['readSharingSettings'] };
      tags.push(made);
      return reply(200, made);
    }
    if (path === '/issues' && init.method === 'POST') return opts.refuseFields && body!.customFields ? reply(400, {}) : reply(200, { ...issue, tags: [] });
    if (path === '/issues') return reply(200, [issue]);
    if (path === '/issues/2-1/tags' && init.method === 'POST') issue.tags = [...issue.tags, tags.find((t) => t.id === body!.id)!];
    if (path === '/issues/2-1/tags') return reply(200, issue.tags);
    if (init.method === 'DELETE') {
      issue.tags = issue.tags.filter((t) => !path.endsWith(t.id));
      return { status: 200, headers: { get: () => null }, json: async () => Promise.reject(new Error('empty')) };
    }
    return reply(200, issue);
  };
  return { provider: new YouTrackProvider(KEY, { fetch, sleep: async () => undefined }), sent, issue };
}
const fields = (over: Partial<IssueFields> = {}): IssueFields => ({ title: 'New', description: 'Why', status: 'in_progress', priority: 'urgent', labels: [], ...over });

describe('YouTrack addresses', () => {
  it('keeps the path YouTrack is under, and drops the page it was copied from', () => {
    expect(youTrackSite('acme')).toBe('https://acme.youtrack.cloud');
    expect(youTrackSite('acme.myjetbrains.com')).toBe('https://acme.myjetbrains.com/youtrack');
    expect(youTrackSite('http://10.0.0.5:8080/youtrack/issue/PLAT-1?x=1')).toBe('http://10.0.0.5:8080/youtrack');
    expect(youTrackSite('https://me:secret@acme.dev')).toBeUndefined();
    expect(youTrackSite('not a site')).toBeUndefined();
    expect(youTrackProblem({ site: 'acme', token: 'lin_api_x' })).toBeDefined();
    expect(youTrackProblem({ site: 'acme', token: TOKEN })).toBeUndefined();
  });
});

describe('a project’s own fields', () => {
  it('reads states by whether they’re resolved, then their name, and finds the nearest one back', () => {
    const states = [{ name: 'Submitted' }, { name: 'Open' }, { name: 'In Progress' }, { name: 'Won’t fix', isResolved: true }, { name: 'Verified', isResolved: true }];
    expect(states.map(statusFromYouTrack)).toEqual(['backlog', 'todo', 'in_progress', 'canceled', 'done']);
    expect(stateForYouTrack(states, 'in_review')?.name).toBe('In Progress');
    expect(stateForYouTrack([{ name: 'Open' }], 'done')).toBeUndefined();
  });

  it('leaves out what the project lacks, what a workflow moves, and time estimates', () => {
    const f = (name: string, type: string, over: Partial<ProjectField> = {}): ProjectField => ({ name, type, canBeEmpty: true, machine: false, values: [{ name: 'Open' }], ...over });
    const change = { status: 'todo', priority: 'high', due: '2027-01-31', estimate: 3 } as const;
    expect(customFieldsFor(pickFields([]), change)).toEqual([]);
    expect(customFieldsFor(pickFields([f('State', 'state[1]', { machine: true }), f('Estimation', 'period')]), change)).toEqual([]);
    expect(customFieldsFor(pickFields([f('Due Date', 'date'), f('Story points', 'integer')]), change)).toEqual([
      { name: 'Due Date', $type: 'DateIssueCustomField', value: Date.parse('2027-01-31T12:00:00Z') },
      { name: 'Story points', $type: 'SimpleIssueCustomField', value: 3 },
    ]);
  });
});

describe('a YouTrack project', () => {
  it('makes an issue in the project’s own values, and without them when a workflow turns them down', async () => {
    const yt = fakeYouTrack();
    await yt.provider.create('0-1', fields());
    expect(yt.sent.find((s) => s.method === 'POST')?.body?.customFields).toEqual([
      { name: 'State', $type: 'StateIssueCustomField', value: { name: 'In Progress' } },
      { name: 'Priority', $type: 'SingleEnumIssueCustomField', value: { name: 'Critical' } },
    ]);
    const strict = fakeYouTrack({ refuseFields: true });
    expect((await strict.provider.create('0-1', fields())).key).toBe('PLAT-1');
    expect(strict.sent.filter((s) => s.method === 'POST' && s.path === '/issues').map((s) => Boolean(s.body?.customFields))).toEqual([true, false]);
  });

  it('an issue it made is linked even when YouTrack is lost right after, so it’s never made twice', async () => {
    const yt = fakeYouTrack({ downAfterCreate: true });
    expect(await yt.provider.create('0-1', fields({ labels: ['api'] }))).toMatchObject({ id: '2-1', key: 'PLAT-1' });
  });

  it('syncs shared tags as labels, and never shows or touches a private one', async () => {
    const yt = fakeYouTrack();
    expect((await yt.provider.changed('0-1', 1))[0]?.labels).toEqual(['old']);
    const after = await yt.provider.update('0-1', '2-1', { labels: ['api'] });
    expect(after.labels).toEqual(['api']);
    expect(yt.issue.tags.map((t) => t.name)).toEqual(['later', 'api']);
    expect(yt.issue.tags.at(-1)?.readSharingSettings.permittedGroups).toEqual([{ id: 'team' }]);
  });

  it('lists people without you and who’s banned, and an error never carries the token', async () => {
    expect(await fakeYouTrack().provider.people('0-1')).toEqual([{ id: '1-2', name: 'Ata' }]);
    const err = await fakeYouTrack({ status: 401 }).provider.teams().catch((e: unknown) => e);
    expect(err).toMatchObject({ code: 'auth' });
    expect(String(err)).not.toContain(TOKEN);
  });
});
