import type { GhRunner, GitHubRepo } from '../../../workspaces/github.js';
import { type TriggerEvent, isObj, num, remember, str, time } from './types.js';
import { webhookEvent } from './webhook.js';

/**
 * What GitHub couldn't deliver to a webhook whale (this computer was off, or its address had
 * changed): GitHub never sends those again by itself, but keeps each for 3 days, and `gh` may read
 * them with the access it has anyway for someone who admins the repository. Only reads.
 */

/** Since when it listens, and the deliveries (GitHub's guid) it had: both ways to it share this. */
export interface HookCursor {
  readonly since: number;
  readonly seen: readonly string[];
}

/** One look brings at most this many: each is a call of its own. */
const AT_ONCE = 20;
/** Refused here on purpose, so it isn't missed: a wrong signature, too big, too many. */
const REFUSED: ReadonlySet<number> = new Set([401, 413, 429]);

export const isHookCursor = (c: unknown): c is HookCursor => isObj(c) && typeof c.since === 'number' && Array.isArray(c.seen);

/** A delivery's id can be bigger than a number holds: kept as text. */
const parse = (json: string): unknown => JSON.parse(json.replace(/("id":\s*)(\d+)/g, '$1"$2"'));
const list = (json: string): Record<string, unknown>[] => {
  const got = parse(json);
  return Array.isArray(got) ? got.filter(isObj) : [];
};

const pathOf = (url: string): string => {
  try {
    return new URL(url).pathname.replace(/\/+$/, '');
  } catch {
    return '';
  }
};

/** The deliveries that never arrived, oldest first; undefined: GitHub has no webhook for this whale. Throws when gh may not read them. */
export async function lookMissed(gh: GhRunner, repo: GitHubRepo, hookPath: string, cursor: HookCursor): Promise<{ readonly events: readonly TriggerEvent[]; readonly cursor: HookCursor } | undefined> {
  const host = repo.host === 'github.com' ? [] : ['--hostname', repo.host];
  const at = `repos/${repo.owner}/${repo.repo}/hooks`;
  // By its path, which holds this whale's own secret: an older address of it counts too.
  const hooks = list(await gh(['api', ...host, `${at}?per_page=100`])).filter((h) => isObj(h.config) && pathOf(str(h.config.url) ?? '').endsWith(hookPath));
  if (!hooks.length) return undefined;
  const events: TriggerEvent[] = [];
  let { seen } = cursor;
  for (const hook of hooks) {
    const tries = list(await gh(['api', ...host, `${at}/${str(hook.id)}/deliveries?per_page=100`]));
    const arrived = new Set(tries.filter((d) => arrivedOrRefused(num(d.status_code))).map((d) => str(d.guid)));
    const missed = new Map<string, Record<string, unknown>>();
    for (const d of tries) {
      const guid = str(d.guid);
      if (guid && !arrived.has(guid) && !seen.includes(guid) && d.event !== 'ping' && time(d.delivered_at) >= cursor.since) missed.set(guid, d);
    }
    for (const [guid, d] of [...missed].sort(([, a], [, b]) => time(a.delivered_at) - time(b.delivered_at)).slice(0, AT_ONCE)) {
      const full: unknown = JSON.parse(await gh(['api', ...host, `${at}/${str(hook.id)}/deliveries/${str(d.id)}`]));
      const request = isObj(full) && isObj(full.request) ? full.request : undefined;
      if (!request) continue;
      const headers = Object.fromEntries(Object.entries(isObj(request.headers) ? request.headers : {}).flatMap(([k, v]) => (typeof v === 'string' ? [[k.toLowerCase(), v]] : [])));
      const event = webhookEvent(Buffer.from(JSON.stringify(request.payload ?? null)), headers);
      events.push({ ...event, summary: `${event.summary}, sent while it couldn’t arrive` });
      seen = remember(seen, [guid]);
    }
  }
  return { events, cursor: { ...cursor, seen } };
}

const arrivedOrRefused = (code: number | undefined): boolean => code !== undefined && ((code >= 200 && code < 300) || REFUSED.has(code));
