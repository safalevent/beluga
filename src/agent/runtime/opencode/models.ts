import { execFile } from '../../../core/proc.js';
import { codexCommand } from '../codex/app-server.js';
import { openCodeGeneration } from './connection.js';

/** A model as the picker shows it (value `provider/model`, the efforts it takes). */
export interface OpenCodeModelChoice {
  readonly value: string;
  readonly label: string;
  readonly description: string;
  readonly efforts?: readonly string[];
}

/** Beluga's effort names, as OpenCode calls a model's variants of the same names. */
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;

interface VerboseModel {
  readonly id?: string;
  readonly providerID?: string;
  readonly name?: string;
  readonly status?: string;
  readonly variants?: Readonly<Record<string, unknown>>;
  readonly limit?: { readonly context?: number };
}

const tokens = (n: number | undefined): string => (!n ? '' : n >= 1_000_000 ? `${Math.round(n / 100_000) / 10}M` : `${Math.round(n / 1000)}K`);

/**
 * `opencode models --verbose` as picker rows: each model under its `provider/model` id, its name,
 * whose it is and how much it holds, and the efforts it takes (its variants Beluga has names for).
 * The output is each model's id on a line, then its JSON.
 */
export function parseModels(out: string): OpenCodeModelChoice[] {
  const rows: OpenCodeModelChoice[] = [];
  // A model's id may hold spaces (a custom provider's), and Windows ends lines with \r\n.
  for (const part of out.split(/^(?=[\w.@-]+\/[^\r\n]+\r?\n\{)/m)) {
    const nl = part.indexOf('\n');
    if (nl === -1) continue;
    let m: VerboseModel;
    try {
      m = JSON.parse(part.slice(nl + 1)) as VerboseModel;
    } catch {
      continue;
    }
    if (!m.id || !m.providerID || m.status === 'deprecated') continue;
    rows.push(choice(m.id, m.providerID, m.name, Object.keys(m.variants ?? {}), m.limit?.context));
  }
  return rows;
}

const choice = (id: string, providerID: string, name: string | undefined, variants: readonly string[], context: number | undefined): OpenCodeModelChoice => {
  const efforts = EFFORTS.filter((e) => variants.includes(e));
  const held = tokens(context);
  return { value: `${providerID}/${id}`, label: name || id, description: [providerID, held ? `${held} context` : ''].filter(Boolean).join(' · '), ...(efforts.length ? { efforts } : {}) };
};

interface ApiModel {
  readonly id?: string;
  readonly providerID?: string;
  readonly name?: string;
  readonly status?: string;
  readonly enabled?: boolean;
  readonly variants?: ReadonlyArray<{ readonly id?: string }>;
  readonly limit?: { readonly context?: number };
}

/** OpenCode 2's `opencode api get /api/model` as picker rows; undefined when it isn't that answer. */
export function parseApiModels(out: string): OpenCodeModelChoice[] | undefined {
  let data: unknown;
  try {
    data = (JSON.parse(out) as { data?: unknown }).data;
  } catch {
    return undefined;
  }
  if (!Array.isArray(data)) return undefined;
  return (data as ApiModel[])
    .filter((m) => m.id && m.providerID && m.status !== 'deprecated' && m.enabled !== false)
    .map((m) => choice(m.id!, m.providerID!, m.name, (m.variants ?? []).flatMap((v) => (v.id ? [v.id] : [])), m.limit?.context));
}

const MODELS_TIMEOUT_MS = 20_000;
const CACHE_MS = 60_000;
let cached: { readonly bin: string; readonly at: number; readonly models: Promise<OpenCodeModelChoice[] | undefined> } | undefined;

/** Run `opencode <args>` and give its output (undefined when it failed). */
export function openCode(bin: string, args: readonly string[], timeout = MODELS_TIMEOUT_MS, cwd?: string): Promise<string | undefined> {
  const how = codexCommand(bin, args);
  return new Promise((resolve) => {
    execFile(how.command, [...how.args], { timeout, maxBuffer: 16 * 1024 * 1024, shell: how.shell, windowsHide: true, ...(cwd ? { cwd } : {}) }, (err, stdout) => resolve(err ? undefined : stdout));
  });
}

/** OpenCode 2's models. Its background service, just started, answers with none (or fails) for a few seconds, so it is asked again. */
export async function apiModels(bin: string, ask = openCode, wait = (ms: number) => new Promise((r) => setTimeout(r, ms)), tries = 4): Promise<OpenCodeModelChoice[] | undefined> {
  const out = await ask(bin, ['api', 'get', '/api/model']);
  const models = out === undefined ? undefined : parseApiModels(out);
  if (models?.length || tries <= 1) return models;
  await wait(2_000);
  return apiModels(bin, ask, wait, tries - 1);
}

/** The models your OpenCode offers (every provider you've set up, its free ones too); kept a minute. */
export function listOpenCodeModels(bin: string, now = Date.now()): Promise<OpenCodeModelChoice[] | undefined> {
  if (cached && cached.bin === bin && now - cached.at < CACHE_MS) return cached.models;
  const models = openCodeGeneration(bin).then((g) =>
    g === 1
      ? openCode(bin, ['models', '--verbose']).then((out) => (out === undefined ? undefined : parseModels(out)))
      : apiModels(bin),
  );
  cached = { bin, at: now, models };
  return models;
}
