import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '../components/Icon.js';
import { useApp } from '../lib/beluga.js';
import s from './draft.module.css';
import { matchTasks, type TaskPick } from './task-match.js';

interface TaskNameFieldProps {
  readonly projectId: string;
  readonly name: string;
  /** The task picked (its key): the worktree starts on it and is named after it (a pick clears the typed name). */
  readonly task: string | undefined;
  readonly onName: (name: string) => void;
  readonly onTask: (task: string | undefined) => void;
}

/**
 * The Name field of a new worktree, as wide as its words. What you type finds the project's tasks;
 * one picked replaces the name with its chip, and the worktree starts on that task. The list's
 * last row keeps the words as a plain name instead (no task), as does clicking away.
 */
export function TaskNameField({ projectId, name, task, onName, onTask }: TaskNameFieldProps) {
  const issues = useApp((st) => st.board.issues);
  const picked = task ? issues.find((i) => i.key === task) : undefined;
  const [open, setOpen] = useState(false);
  // Empty and not in use, it reads as a button ("Task"); clicked, it says what to type.
  const [focused, setFocused] = useState(false);
  const placeholder = focused ? 'Find a task, or a name' : 'Task';
  // Its width, measured from a hidden copy of its words, so a change of width can spring (CSS can't animate auto).
  const mirror = useRef<HTMLSpanElement>(null);
  const [width, setWidth] = useState<number>();
  const shown = name || placeholder;
  useLayoutEffect(() => {
    if (mirror.current) setWidth(Math.ceil(mirror.current.getBoundingClientRect().width) + 2);
  }, [shown]);
  const [at, setAt] = useState(0);
  const matches = useMemo(() => (open && !task ? matchTasks(issues, projectId, name) : []), [open, task, issues, projectId, name]);
  // The tasks, then one more row: the words as they are, as its name (no task).
  const rows = matches.length ? matches.length + 1 : 0;
  const pick = (m: TaskPick | undefined): void => {
    if (m) onTask(m.key);
    setOpen(false);
    document.dispatchEvent(new CustomEvent('beluga:focus-composer'));
  };

  if (task) {
    return (
      <span className={s.taskChip} title={picked?.title ?? task}>
        <Icon name="task" size={11} />
        <span className={s.taskKey}>{task}</span>
        {picked ? <span className={s.taskTitle}>{picked.title}</span> : null}
        <button type="button" className={s.taskClear} aria-label={`Not on ${task}`} onClick={() => onTask(undefined)}>
          <Icon name="x" size={9} />
        </button>
      </span>
    );
  }

  return (
    // data-empty: nothing typed, so the field can go when the row is narrow (it's the least needed).
    <span className={s.nameWrap} style={width ? { width } : undefined} data-empty={name ? undefined : ''}>
      <span ref={mirror} className={s.nameMirror} aria-hidden="true">
        {shown}
      </span>
      {name ? null : (
        <span className={s.nameIcon} aria-hidden="true">
          <Icon name="task" size={11} />
        </span>
      )}
      <input
        className={`${s.name} selectable`}
        size={1}
        aria-label="Worktree name"
        aria-autocomplete="list"
        aria-expanded={matches.length > 0}
        placeholder={placeholder}
        value={name}
        maxLength={60}
        spellCheck={false}
        onFocus={() => {
          setFocused(true);
          setOpen(true);
        }}
        onBlur={() => {
          setFocused(false);
          setOpen(false);
        }}
        onChange={(e) => {
          onName(e.target.value);
          setOpen(true);
          setAt(0);
        }}
        onKeyDown={(e) => {
          if (rows && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
            e.preventDefault();
            setAt((n) => (n + (e.key === 'ArrowDown' ? 1 : rows - 1)) % rows);
            return;
          }
          if (e.key === 'Escape' && rows) {
            e.preventDefault();
            setOpen(false);
            return;
          }
          if (e.key === 'Tab' && matches[at]) {
            e.preventDefault();
            pick(matches[at]);
            return;
          }
          // Return picks the row shown (a task, or the words as its name); with no list, it goes to the task box.
          if (e.key === 'Enter') {
            e.preventDefault();
            pick(matches[at]);
          }
        }}
      />
      {matches.length ? (
        <ul className={s.taskList} role="listbox" aria-label="Tasks">
          {matches.map((m, n) => (
            <li
              key={m.key}
              role="option"
              aria-selected={n === at}
              className={n === at ? `${s.taskOption} ${s.taskOptionOn}` : s.taskOption}
              // Before the input's blur closes the list.
              onMouseDown={(e) => {
                e.preventDefault();
                pick(m);
              }}
              onMouseEnter={() => setAt(n)}
            >
              <Icon name="task" size={11} />
              <span className={s.taskKey}>{m.key}</span>
              <span className={s.taskTitle}>{m.title}</span>
            </li>
          ))}
          <li
            role="option"
            aria-selected={at === matches.length}
            className={at === matches.length ? `${s.taskOption} ${s.taskOptionOn}` : s.taskOption}
            onMouseDown={(e) => {
              e.preventDefault();
              pick(undefined);
            }}
            onMouseEnter={() => setAt(matches.length)}
          >
            <Icon name="branch" size={11} />
            <span className={s.taskTitle}>
              Name it <span className={s.taskKey}>{name.trim()}</span>, no task
            </span>
          </li>
        </ul>
      ) : null}
    </span>
  );
}
