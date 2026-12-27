/** A whale's own files, as the screens and its agent read them (whale-files.ts). Browser-safe. */

/** What is its own in its folder: scripts it runs again, notes, scratch. */
export const WORK_DIR = 'work';

export interface WhaleFile {
  /** Its name in the folder, with `/` between folders ("charts/july.png"). */
  readonly name: string;
  readonly size: number;
  readonly at: number;
  /** In `work/`: its own, not made for the user. */
  readonly work?: true;
}

/** A file a run made or changed for the user, kept with the run. */
export type RunMade = Pick<WhaleFile, 'name' | 'size'>;
/** So many are kept with a run; the rest are on its page. */
export const MADE_KEPT = 12;

export const baseName = (name: string): string => name.slice(name.lastIndexOf('/') + 1);

/** The folder as its agent is told of it: where, what goes where, and what is there now. */
export function whaleFilesLines(folder: string, files: readonly WhaleFile[], fence: (text: string) => string): string[] {
  const listed = [...files].sort((a, b) => Number(b.work ?? false) - Number(a.work ?? false)).slice(0, 40);
  return [
    `You have a folder of your own that stays from run to run: ${folder}`,
    `Look there first. Its ${WORK_DIR}/ is for you: scripts you use again, notes for your next run (${WORK_DIR}/notes.md: what you learned, where you left off), data to compare with, scratch. When a script there does the job, run it or mend it, don’t write it again.`,
    'Everything else in the folder is for the user: a report, a chart, a table, a page. They see those files on your page, and each one you make or change comes as a card with a preview right under your message. So save the file there under a clear name, overwrite the same name when it is the new version of the same thing, and say in a line what it is. Don’t paste its content or its path.',
    'You may write in this folder even when you may only look. Never put a key or a password there. In a project’s main folder commands only read: there you can keep notes and files, not scripts; a script step runs one from $WHALE_FILES.',
    `<your_files>\n${fence(listed.map((f) => `- ${f.name} · ${f.size} bytes · ${new Date(f.at).toISOString().slice(0, 16).replace('T', ' ')} UTC`).join('\n') || 'Nothing yet.').replace(/<\/?your_files>/gi, '')}${files.length > listed.length ? `\n(and ${files.length - listed.length} more)` : ''}\n</your_files>`,
  ];
}
