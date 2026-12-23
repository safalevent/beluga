import { createContext } from 'react';
import { ProjectIcon } from '../components/ProjectIcon.js';
import { useApp } from '../lib/beluga.js';
import { useProjectColor } from './row-color-view.js';
import s from './Sidebar.module.css';

/** The project whose list a row is drawn in: its row doesn't say that project again. */
export const ListedIn = createContext<string | undefined>(undefined);

export interface MarkedProject {
  /** Its id here. None: a project on another computer, which may be here under the same name. */
  readonly id?: string;
  readonly name: string;
}

/** The projects a chat works in, after its name: each one's icon, its name on hover. */
export function ProjectMarks({ projects }: { readonly projects: readonly MarkedProject[] }) {
  return (
    <span className={s.projectMarks}>
      {projects.map((p) => (
        <ProjectMark key={p.id ?? p.name} {...p} />
      ))}
    </span>
  );
}

function ProjectMark({ id, name }: MarkedProject) {
  const here = useApp((st) => id ?? st.projects.find((p) => p.root && p.name === name)?.id);
  const color = useProjectColor(here);
  return (
    <span className={s.projectMark} role="img" aria-label={name} title={name} data-works-in={name}>
      <ProjectIcon id={here ?? ''} name={name} size={14} color={color} />
    </span>
  );
}

/** For the row's tooltip: "Works in beluga, landing". */
export const worksInWords = (names: readonly string[]): string => (names.length ? `\nWorks in ${names.join(', ')}` : '');
