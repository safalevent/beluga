/**
 * What a tracker's key looks like (Linear's personal API keys, Jira's site, email and token), checked before anything is sent
 * anywhere: the core when you connect, the Mac app's sheet as you type. Browser-safe.
 */

/** A Linear personal API key. */
export const LINEAR_KEY = /^lin_api_[A-Za-z0-9]{20,80}$/;

/** Where to make one. */
export const LINEAR_KEY_URL = 'https://linear.app/settings/account/security';

/** What's wrong with a pasted Linear key, if anything. */
export function linearKeyProblem(key: string): string | undefined {
  if (!key) return 'Paste a Linear API key';
  if (/^lin_oauth_/.test(key)) return 'That’s an OAuth token: make a personal API key instead';
  if (!key.startsWith('lin_api_')) return 'A Linear API key starts with lin_api_';
  if (!LINEAR_KEY.test(key)) return 'That doesn’t look like a whole key: copy it again';
  return undefined;
}

/**
 * Jira Cloud: a site (acme.atlassian.net), the email you sign in with, and an API token. Sync
 * keeps the three as one key (a line each), so they're stored and checked like Linear's.
 */
export interface JiraCredentials {
  /** "https://acme.atlassian.net", as jiraSite() writes it. */
  readonly site: string;
  readonly email: string;
  readonly token: string;
}

/** Where to make an Atlassian API token. */
export const JIRA_KEY_URL = 'https://id.atlassian.com/manage-profile/security/api-tokens';

const JIRA_HOST = /^[a-z0-9][a-z0-9-]{0,62}(\.[a-z0-9][a-z0-9-]{0,62})+$/;
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;
const JIRA_TOKEN = /^[A-Za-z0-9_\-=+/.]{20,400}$/;

/** A site as typed ("acme", "acme.atlassian.net", "https://acme.atlassian.net/jira/…") → "https://acme.atlassian.net"; undefined when it isn't one. */
export function jiraSite(typed: string): string | undefined {
  let host = typed.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/[/?#].*$/, '');
  if (!host) return undefined;
  if (!host.includes('.')) host = `${host}.atlassian.net`;
  return JIRA_HOST.test(host) ? `https://${host}` : undefined;
}

/** The three parts as sync's one key. */
export const jiraKey = (c: JiraCredentials): string => [jiraSite(c.site) ?? c.site.trim(), c.email.trim(), c.token.trim()].join('\n');

/** Sync's key back into its parts; undefined when it isn't one. */
export function parseJiraKey(key: string): JiraCredentials | undefined {
  const [site, email, token, ...rest] = key.split('\n').map((p) => p.trim());
  if (rest.length || !site || !email || !token) return undefined;
  const clean = jiraSite(site);
  return clean ? { site: clean, email, token } : undefined;
}

/** What's wrong with a Jira site, email or token as typed, if anything (the first thing). */
export function jiraProblem(c: Partial<JiraCredentials>): string | undefined {
  if (!c.site?.trim()) return 'Type your Jira site (acme.atlassian.net)';
  if (!jiraSite(c.site)) return 'That doesn’t look like a Jira site: it’s like acme.atlassian.net';
  if (!c.email?.trim()) return 'Type the email you sign in to Jira with';
  if (!EMAIL.test(c.email.trim())) return 'That doesn’t look like an email';
  if (!c.token?.trim()) return 'Paste an Atlassian API token';
  if (!JIRA_TOKEN.test(c.token.trim())) return 'That doesn’t look like a whole token: copy it again';
  return undefined;
}

/** What's wrong with sync's one Jira key, if anything. */
export function jiraKeyProblem(key: string): string | undefined {
  const [site, email, token] = key.split('\n');
  return jiraProblem({ site: site ?? '', email: email ?? '', token: token ?? '' }) ?? (parseJiraKey(key) ? undefined : 'Type the site, email and token again');
}

/**
 * YouTrack, in the cloud or on your own server: its address (with the path it's under, when it has
 * one) and a permanent token. Kept as one key, a line each, like Jira's.
 */
export interface YouTrackCredentials {
  /** "https://acme.youtrack.cloud", "https://acme.myjetbrains.com/youtrack", as youTrackSite() writes it. */
  readonly site: string;
  readonly token: string;
}

/** How to make a permanent token. */
export const YOUTRACK_KEY_URL = 'https://www.jetbrains.com/help/youtrack/cloud/manage-permanent-token.html';

const YOUTRACK_TOKEN = /^perm[:-][A-Za-z0-9+/=._-]{10,500}$/;
/** Pages of YouTrack's own: an address copied from one of them is cut there. */
const YOUTRACK_PAGES = new Set(['api', 'issue', 'issues', 'projects', 'agiles', 'dashboard', 'dashboards', 'articles', 'reports', 'users', 'admin', 'search', 'hub', 'tickets', 'gantt-charts', 'timesheets']);

/** An address as typed ("acme", "acme.youtrack.cloud/issues", "http://tracker.local:8080/youtrack") → where its API is under; undefined when it isn't one. */
export function youTrackSite(typed: string): string | undefined {
  const text = typed.trim();
  if (!text || /\s/.test(text)) return undefined;
  const bare = /^[a-z0-9][a-z0-9-]*$/i.test(text);
  let url: URL;
  try {
    url = new URL(bare ? `https://${text}.youtrack.cloud` : /^https?:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return undefined;
  }
  if (url.username || url.password || !url.hostname) return undefined;
  const parts = url.pathname.split('/').filter(Boolean);
  const page = parts.findIndex((p) => YOUTRACK_PAGES.has(p.toLowerCase()));
  const base = page < 0 ? parts : parts.slice(0, page);
  // The older cloud keeps YouTrack under /youtrack.
  if (!base.length && url.hostname.endsWith('.myjetbrains.com')) base.push('youtrack');
  return `${url.protocol}//${url.host}${base.length ? `/${base.join('/')}` : ''}`;
}

/** The two parts as sync's one key. */
export const youTrackKey = (c: YouTrackCredentials): string => [youTrackSite(c.site) ?? c.site.trim(), c.token.trim()].join('\n');

/** Sync's key back into its parts; undefined when it isn't one. */
export function parseYouTrackKey(key: string): YouTrackCredentials | undefined {
  const [site, token, ...rest] = key.split('\n').map((p) => p.trim());
  if (rest.length || !site || !token) return undefined;
  const clean = youTrackSite(site);
  return clean ? { site: clean, token } : undefined;
}

/** What's wrong with a YouTrack address or token as typed, if anything (the first thing). */
export function youTrackProblem(c: Partial<YouTrackCredentials>): string | undefined {
  if (!c.site?.trim()) return 'Type your YouTrack address (acme.youtrack.cloud)';
  if (!youTrackSite(c.site)) return 'That doesn’t look like a YouTrack address: it’s like acme.youtrack.cloud';
  if (!c.token?.trim()) return 'Paste a YouTrack permanent token';
  if (!/^perm[:-]/.test(c.token.trim())) return 'A YouTrack permanent token starts with perm';
  if (!YOUTRACK_TOKEN.test(c.token.trim())) return 'That doesn’t look like a whole token: copy it again';
  return undefined;
}

/** What's wrong with sync's one YouTrack key, if anything. */
export function youTrackKeyProblem(key: string): string | undefined {
  const [site, token] = key.split('\n');
  return youTrackProblem({ site: site ?? '', token: token ?? '' }) ?? (parseYouTrackKey(key) ? undefined : 'Type the address and token again');
}
