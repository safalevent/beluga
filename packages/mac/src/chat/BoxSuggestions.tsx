import { Fragment, type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { localDirKey } from '@beluga/core/local-key.js';
import { workspaceMentions } from '@beluga/core/mentions.js';
import { projectsToFind } from '@beluga/core/sentinel/whose.js';
import { caretAfter, mentionDir, peopleSuggestions, suggest, suggestAt, type Suggestion } from '@beluga/ui/suggest.js';
import { shareNameOf } from '@beluga/shared/share-names.js';
import { cx } from '../components/ui.js';
import { useActions } from '../lib/actions.js';
import { useApi, useApp, useBeluga, useMachine } from '../lib/beluga.js';
import { offeredPlaces, usePlaceTags } from '../machines/use-place-tags.js';
import { sameDeep } from '../lib/stable.js';
import { handleInvite } from '../lib/invite-command.js';
import { MAX_LISTED, SuggestionBody, sectionOf, useHeldPick } from './Suggestions.js';
import { caretOnDraw, useCaret } from './use-caret.js';
import { useSkills } from './use-skills.js';
import { useWorktreeFiles } from './use-worktree-files.js';
import { BELUGA_COMMAND_NAMES } from './command-chip.js';
import s from './composer.module.css';

/**
 * The chat box's / and @ suggestions for another text box (the project home's New Worktree):
 * commands, people, projects, and with `filesOf` a folder's files for "@src/au". Returns the
 * list to draw (above the box) and a key handler that says whether it took the key.
 * With `people`, "@" offers only them (New Task: who the words are about), and nothing else.
 * With `skillsIn`, "/" also offers Claude's skills and custom commands from that folder.
 */
export function useBoxSuggestions({
  text,
  setText,
  filesOf,
  people,
  skillsIn,
  className,
}: {
  text: string;
  setText: (text: string) => void;
  filesOf?: string | undefined;
  people?: ReadonlyArray<{ readonly name: string; readonly hint: string }>;
  /** The folder whose Claude skills "/" offers (the project home: its main folder). */
  skillsIn?: string | undefined;
  /** Where the list sits, when not above the box. */
  className?: string;
}): { list: ReactNode; onKey: (e: React.KeyboardEvent) => boolean; open: boolean; commands: readonly string[] } {
  const api = useApi();
  const { client, ui } = useBeluga();
  const actions = useActions();
  // Only what the suggestions read, so a streamed step elsewhere doesn't draw the box again.
  const state = useApp((st) => ({ selfId: st.selfId, peers: st.peers, dirCache: st.dirCache, projects: st.projects, findable: projectsToFind(st), network: { friends: st.network.friends } }), (a, b) => sameDeep(a, b, 2));
  const machine = useMachine();
  const placeTags = usePlaceTags();
  const [selected, setSelected] = useState(0);
  const [hidden, setHidden] = useState(false);
  const share = filesOf ? shareNameOf(filesOf) : undefined;
  // "@" typed in the middle of the words too: what's typed up to the caret.
  const caret = useCaret(text);
  const skills = useSkills(skillsIn ? 'draft' : '', Boolean(skillsIn) && text.startsWith('/') && !text.includes(' '), skillsIn);
  // What a picked "/name " may be, for its chip in the box (BLG-1187).
  const commands = useMemo(() => (people ? [] : [...BELUGA_COMMAND_NAMES, ...skills.map((k) => k.name)]), [people, skills]);
  const atDir = share ? mentionDir(typeof caret === 'number' ? text.slice(0, caret) : text) : undefined;
  useEffect(() => {
    if (share && atDir !== undefined) void api.files.loadDir({ owner: state.selfId, share, path: atDir });
  }, [share, atDir, state.selfId]);
  const files = useWorktreeFiles(filesOf, atDir !== undefined);
  useEffect(() => {
    setHidden(false);
    setSelected(0);
  }, [text]);
  const suggestions: Suggestion[] = useMemo(
    () =>
      hidden || !text
        ? []
        : suggestAt(text, caret, (head) => people
          ? peopleSuggestions(head, people)
          : suggest(head, {
            peers: state.peers,
            selfId: state.selfId,
            dirCache: state.dirCache,
            listLocalDirs: (dir) => state.dirCache[localDirKey(dir)] ?? [],
            workspaces: workspaceMentions(state.findable),
            friends: state.network.friends,
            projects: state.projects.filter((p) => p.root),
            places: offeredPlaces(placeTags, machine),
            ...(share ? { entries: (dir: string) => state.dirCache[`${state.selfId}:${share}/${dir}`], files } : {}),
            ...(skills.length ? { skills } : {}),
          })),
    [text, caret, hidden, people, state.peers, state.selfId, state.dirCache, state.projects, state.findable, state.network.friends, share, files, skills, placeTags, machine],
  );
  const listed = Math.min(suggestions.length, MAX_LISTED);
  const pick = Math.min(selected, Math.max(0, listed - 1));
  useHeldPick(suggestions, text, pick, setSelected);
  const ref = useRef<HTMLDivElement>(null);
  const byKeys = useRef(false);
  useLayoutEffect(() => {
    if (byKeys.current) ref.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [pick, listed]);
  const accept = (sug: Suggestion): void => {
    if (sug.enter === 'submit') {
      setText('');
      // "/invite @ata" picked here does what typing it does (BLG-340): the daemon can't see what's on screen.
      if (!handleInvite(client, ui, sug.value)) actions.submit(sug.value);
      return;
    }
    // Picked in the middle of the words: the caret right after it, the rest as it was.
    const box = document.activeElement;
    setText(sug.value);
    if (sug.caret !== undefined && (box instanceof HTMLTextAreaElement || box instanceof HTMLInputElement)) caretOnDraw(box, caretAfter(sug, sug.value));
  };
  const onKey = (e: React.KeyboardEvent): boolean => {
    if (!suggestions.length || e.nativeEvent.isComposing) return false;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      byKeys.current = true;
      setSelected((n) => (Math.min(n, listed - 1) + (e.key === 'ArrowDown' ? 1 : -1) + listed) % listed);
    } else if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && !e.metaKey && !e.ctrlKey && suggestions[pick]?.value !== text)) accept(suggestions[pick]!);
    else if (e.key === 'Escape') setHidden(true);
    else return false;
    e.preventDefault();
    return true;
  };
  const list = suggestions.length ? (
    <div ref={ref} className={cx(s.suggestions, className)} role="listbox" aria-label="Suggestions">
      {suggestions.slice(0, MAX_LISTED).map((sug, i, all) => (
        <Fragment key={`${sug.value}:${i}`}>
        {sectionOf(sug, all[i - 1]) ? (
          <div className={s.sugSection} role="presentation">
            {sectionOf(sug, all[i - 1])}
          </div>
        ) : null}
        <div
          role="option"
          aria-selected={i === pick}
          className={cx(s.suggestion, (sug.task || sug.kind) && s.sugTask, i === pick && s.suggestionOn)}
          onMouseEnter={() => {
            byKeys.current = false;
            setSelected(i);
          }}
          onMouseDown={(e) => (e.preventDefault(), accept(sug))}
        >
          <SuggestionBody sug={sug} />
        </div>
        </Fragment>
      ))}
    </div>
  ) : null;
  return { list, onKey, open: suggestions.length > 0, commands };
}
