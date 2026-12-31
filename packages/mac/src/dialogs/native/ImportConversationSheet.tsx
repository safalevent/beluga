import { underPart } from '@beluga/shared/path-inside.js';
import { useEffect, useMemo, useState } from 'react';
import { formatBytes } from '@beluga/shared/format.js';
import { Field, FormSheet, Popup, TextInput } from '../../components/FormSheet.js';
import { Icon, type IconName } from '../../components/Icon.js';
import { Button, cx } from '../../components/ui.js';
import { tildePath } from '../../layout/outside-model.js';
import { useApi, useApp, useMachine } from '../../lib/beluga.js';
import { thisComputer } from '../../lib/os-words.js';
import { sayFailed } from '../../lib/step-attempt.js';
import { pickFiles, pickFolders } from '../../lib/projects.js';
import { NO_PROJECT_LABEL } from '../../plans/PlanSheets.js';
import { agoText } from '../../views/project/home-model.js';
import s from './import-conversation.module.css';

/** A chat of its own, in no project (the core's CHATS_PROJECT): it goes under Chats in the sidebar. */
const NO_PROJECT = 'chats';

/** More than this many, and the list gets a search field. */
const SEARCH_FROM = 8;

type LocalApp = 'claude' | 'codex' | 'gemini';
type ExportApp = 'claude' | 'chatgpt' | 'gemini';

/** The apps on this Mac, looked in together. */
const LOCAL_APPS: ReadonlyArray<{ app: LocalApp; name: string; icon: IconName }> = [
  { app: 'claude', name: 'Claude Code', icon: 'claude' },
  { app: 'codex', name: 'Codex', icon: 'codex' },
  { app: 'gemini', name: 'Gemini CLI', icon: 'antigravity' },
];

const EXPORT_APPS: Readonly<Record<ExportApp, { name: string; icon: IconName }>> = {
  claude: { name: 'claude.ai', icon: 'claude' },
  chatgpt: { name: 'ChatGPT', icon: 'openai' },
  gemini: { name: 'Gemini', icon: 'antigravity' },
};

/** Where a conversation ran, said from the folder looked in ("" when it's that folder, or not known). */
function whereIn(dir: string, cwd: string, home: string): string {
  if (cwd === dir) return '';
  return underPart(dir, cwd) ?? tildePath(home, cwd);
}

/** One conversation in the list, whichever app it came from. */
interface Row {
  /** Unique in the list: its app and id. */
  readonly key: string;
  readonly source: LocalApp | 'export';
  readonly id: string;
  /** The export file it's in (an export's row). */
  readonly file?: string;
  readonly app: string;
  readonly icon: IconName;
  readonly title: string;
  readonly detail: string;
  readonly lastModified: number;
  readonly wsId?: string;
}

/** An export file added to the list: its rows, or what was wrong with it. */
type Added = { readonly file: string; readonly rows: readonly Row[] } | { readonly file: string; readonly error: string };

/**
 * Import Conversations (BLG-321, BLG-1597): every conversation Beluga finds from your AI apps, in
 * one list, newest first. Claude Code, Codex and Gemini CLI: with No project (how it opens), those
 * of every folder; with a project, those that ran in its folder; or in a folder you choose. Add
 * Export File… adds the chats of an export from claude.ai, ChatGPT or Gemini. Each one comes in as a chat; Bring In All brings the whole list in.
 */
export function ImportConversationSheet({ projectId: given, close }: { projectId?: string; close: () => void }) {
  const api = useApi();
  // On a computer's page, its folders (BLG-793).
  const machine = useMachine();
  const projects = useApp((st) => st.projects);
  const home = useApp((st) => st.home);
  const local = useMemo(() => projects.filter((p) => p.root), [projects]);
  const [chosenProject, setProjectId] = useState(given ?? NO_PROJECT);
  const project = local.find((p) => p.id === chosenProject);
  const [dir, setDir] = useState<string>();
  const [found, setFound] = useState<{ dir: string; rows: readonly Row[] }>();
  const [added, setAdded] = useState<readonly Added[]>([]);
  const [reading, setReading] = useState(0);
  const [show, setShow] = useState('all');
  const [picked, setPicked] = useState<string>();
  const [name, setName] = useState('');
  const [named, setNamed] = useState(false);
  const [query, setQuery] = useState('');
  const [bringing, setBringing] = useState(false);

  // Every app on this Mac at once: their conversations in the folder, in one list.
  const target = project?.id ?? NO_PROJECT;
  const projectRoot = project?.root;
  useEffect(() => {
    let live = true;
    setFound(undefined);
    void Promise.all(
      LOCAL_APPS.map(({ app, name: appName, icon }) =>
        api.workspaces
          .outsideConversations(target, dir, app)
          .then((r) => ({ dir: r.dir, rows: r.conversations.map((c): Row => ({ key: `${app}:${c.sessionId}`, source: app, id: c.sessionId, app: appName, icon, title: c.title, detail: [c.wsId ? 'Brought in already' : '', appName, whereIn(r.dir, c.cwd, home), agoText(c.lastModified), formatBytes(c.bytes)].filter(Boolean).join(' · '), lastModified: c.lastModified, ...(c.wsId ? { wsId: c.wsId } : {}) })) }))
          .catch(() => ({ dir: '', rows: [] as Row[] })),
      ),
    ).then((all) => {
      if (live) setFound({ dir: all.find((a) => a.dir)?.dir ?? dir ?? projectRoot ?? '', rows: all.flatMap((a) => a.rows) });
    });
    return () => {
      live = false;
    };
  }, [api, target, projectRoot, dir, home]);

  const addExports = (files: readonly string[]): void => {
    for (const file of files.filter((f) => !added.some((a) => a.file === f))) {
      setReading((n) => n + 1);
      void api.workspaces
        .exportConversations(file)
        .then(
          (r): Added => {
            const { name: appName, icon } = EXPORT_APPS[r.app as ExportApp] ?? { name: r.app, icon: 'file' as const };
            return { file, rows: r.conversations.map((c): Row => ({ key: `${r.app}-export:${c.id}`, source: 'export', id: c.id, file, app: appName, icon, title: c.title, detail: [c.wsId ? 'Brought in already' : '', appName, agoText(c.lastModified), `${c.messageCount} ${c.messageCount === 1 ? 'message' : 'messages'}`].filter(Boolean).join(' · '), lastModified: c.lastModified, ...(c.wsId ? { wsId: c.wsId } : {}) })) };
          },
          (err: unknown): Added => ({ file, error: err instanceof Error ? err.message : 'That export couldn’t be read' }),
        )
        .then((a) => setAdded((was) => [...was.filter((x) => x.file !== file), a]))
        .finally(() => setReading((n) => n - 1));
    }
  };

  const rows: readonly Row[] = useMemo(() => [...(found?.rows ?? []), ...added.flatMap((a) => ('rows' in a ? a.rows : []))].sort((a, b) => b.lastModified - a.lastModified), [found, added]);
  const apps = useMemo(() => [...new Set(rows.map((r) => r.app))], [rows]);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rows.filter((r) => (show === 'all' || r.app === show) && (!q || r.title.toLowerCase().includes(q) || r.detail.toLowerCase().includes(q)));
  }, [rows, query, show]);
  // The first one shown that isn't here yet starts picked.
  useEffect(() => {
    if (!picked || !shown.some((r) => r.key === picked)) setPicked((shown.find((r) => !r.wsId) ?? shown[0])?.key);
  }, [shown, picked]);
  const chosen = rows.find((r) => r.key === picked);
  // The name follows the conversation you pick until you type one of your own.
  useEffect(() => {
    if (chosen && !named) setName(chosen.title);
  }, [chosen, named]);

  const fresh = shown.filter((r) => !r.wsId);
  const opening = Boolean(chosen?.wsId);
  const errors = added.flatMap((a) => ('error' in a ? [`${tildePath(home, a.file)}: ${a.error}`] : []));
  const looking = found?.dir || dir || project?.root || '';

  const bringAll = async (): Promise<void> => {
    if (bringing || !fresh.length) return;
    setBringing(true);
    try {
      // One call per app on this Mac, and per export file: each brings in what it has that isn't here yet.
      const groups = new Map<string, { source: Row['source']; where: string | undefined; ids: readonly string[] }>();
      for (const r of fresh) {
        const key = r.file ?? r.source;
        groups.set(key, { source: r.source, where: r.file ?? (found?.dir || undefined), ids: [...(groups.get(key)?.ids ?? []), r.id] });
      }
      // Searched or one app shown: only those in the list come in.
      const narrowed = shown.length < rows.length;
      for (const g of groups.values()) await api.workspaces.importAll(target, g.source, g.where, narrowed ? [...g.ids] : undefined).catch(() => undefined);
      close();
    } finally {
      setBringing(false);
    }
  };

  return (
    <FormSheet
      title="Import Conversations"
      icon="download"
      intro="Conversations from your other AI apps. Each one comes in as a chat, and your agent goes on with it."
      submitLabel={opening ? 'Open Its Chat' : 'Bring In as a Chat'}
      canSubmit={Boolean(chosen) && (opening || Boolean(name.trim()))}
      onSubmit={() => {
        if (!chosen) return;
        // The chat opens when it's made; a failure opens an alert that says why.
        void api.workspaces.importChat(target, chosen.source, chosen.file ?? (found?.dir || undefined), chosen.id, opening ? undefined : name.trim()).catch((err: unknown) => sayFailed('Couldn’t bring in the conversation', err));
        close();
      }}
      onCancel={close}
      width={600}
      footer={
        fresh.length > 1 ? (
          <Button size="small" variant="quiet" icon="inbox" disabled={bringing} onClick={() => void bringAll()}>
            {bringing ? 'Bringing In…' : `Bring In All (${fresh.length})`}
          </Button>
        ) : undefined
      }
    >
      {local.length ? (
        <Field label="Project" htmlFor="import-project" {...(project ? {} : { hint: 'Each one comes in as a chat of its own, under Chats in the sidebar.' })}>
          <Popup
            id="import-project"
            label="Project"
            value={target}
            options={[...local.map((p) => ({ value: p.id, label: p.name })), { value: NO_PROJECT, label: NO_PROJECT_LABEL }]}
            onChange={(v) => {
              setProjectId(v);
              setDir(undefined);
            }}
          />
        </Field>
      ) : null}
      <Field
        label="From"
        aside={
          <>
            {!project && dir ? (
              <Button size="small" variant="quiet" icon="search" onClick={() => setDir(undefined)}>
                Every Folder
              </Button>
            ) : null}
            <Button
              size="small"
              variant="quiet"
              icon="folder"
              onClick={() =>
                void pickFolders('Choose a folder your AI apps worked in', { machine }).then((p) => {
                  if (p?.[0]) setDir(p[0]);
                })
              }
            >
              {looking ? 'Choose Another Folder…' : 'Choose a Folder…'}
            </Button>
          </>
        }
        hint={looking ? 'Claude Code, Codex and Gemini CLI, in this folder and the folders inside it' : 'Claude Code, Codex and Gemini CLI, whichever folder they worked in'}
      >
        {looking ? (
          <span className={s.where} title={looking}>
            {tildePath(home, looking)}
          </span>
        ) : (
          <span className={s.none}>Every folder</span>
        )}
      </Field>
      <Field
        label="Exports"
        aside={
          <Button
            size="small"
            variant="quiet"
            icon="file"
            onClick={() =>
              void pickFiles('Choose exports from claude.ai, ChatGPT or Google Takeout').then((p) => {
                if (p?.length) addExports(p);
              })
            }
          >
            Add Export File…
          </Button>
        }
        hint={
          <>
            Beluga can’t find ChatGPT app chats on {thisComputer()}: OpenAI keeps them online. In ChatGPT, use Settings › Data controls › Export data, then add the zip OpenAI sends you.
            <br />
            claude.ai: Settings › Privacy › Export data. Gemini: Google Takeout, My Activity as JSON.
          </>
        }
      >
        {added.length ? <span className={s.where}>{added.map((a) => tildePath(home, a.file)).join(', ')}</span> : <span className={s.none}>Chats from claude.ai, ChatGPT or Gemini</span>}
      </Field>
      {rows.length > SEARCH_FROM || apps.length > 1 ? (
        <div className={s.tools}>
          {rows.length > SEARCH_FROM ? <TextInput value={query} onChange={setQuery} placeholder="Search conversations" spellCheck={false} aria-label="Search conversations" className={s.search} /> : <span className={s.search} />}
          {apps.length > 1 ? <Popup id="import-show" label="Show" value={show} options={[{ value: 'all', label: 'All Apps' }, ...apps.map((a) => ({ value: a, label: a }))]} onChange={setShow} /> : null}
        </div>
      ) : null}
      {/* Where the sheet's focus starts: the list, not the buttons (it loads after opening). */}
      <div className={s.focus} data-autofocus tabIndex={-1}>
        {errors.map((e) => (
          <p key={e} className={s.quiet}>
            {e}
          </p>
        ))}
        {!found || (reading > 0 && !rows.length) ? (
          <p className={s.quiet}>Looking for conversations…</p>
        ) : !rows.length ? (
          <p className={s.quiet}>{looking ? 'No Claude Code, Codex or Gemini CLI conversation ran in this folder. Choose another folder, or add an export file for ChatGPT, claude.ai or Gemini chats.' : 'No Claude Code, Codex or Gemini CLI conversation found. For ChatGPT, claude.ai or Gemini chats, add an export file.'}</p>
        ) : (
          <ul className={s.list} role="radiogroup" aria-label="Conversations">
            {shown.map((r) => {
              const on = r.key === picked;
              return (
                <li key={r.key}>
                  <button type="button" role="radio" aria-checked={on} className={cx(s.row, on && s.on)} onClick={() => setPicked(r.key)}>
                    <Icon name={r.icon} size={14} className={s.icon} />
                    <span className={s.text}>
                      <span className={s.title}>{r.title}</span>
                      <span className={s.detail}>{r.detail}</span>
                    </span>
                    {on ? <Icon name="check" size={13} className={s.check} /> : null}
                  </button>
                </li>
              );
            })}
            {!shown.length ? <li className={s.quiet}>Nothing matches “{query.trim()}”</li> : null}
          </ul>
        )}
      </div>
      {chosen && !opening ? (
        <Field label="Name" htmlFor="import-convo-name">
          <TextInput
            id="import-convo-name"
            value={name}
            onChange={(v) => {
              setName(v);
              setNamed(true);
            }}
            maxLength={120}
            spellCheck={false}
          />
        </Field>
      ) : null}
    </FormSheet>
  );
}
