/**
 * A file or folder that isn't there any more. Agents write, move and delete files all the time, so one
 * can go between being listed and being read: normal, and never worth the system's own error text.
 */

/** What a person reads instead of "ENOENT: no such file or directory, stat '/Users/…'". */
export const FILE_GONE = 'That file or folder isn’t there any more. It was moved or deleted.';

const textOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** Whether an error is the file system saying so. A program that isn't installed ("spawn gh ENOENT") is not this. */
export const isFileGone = (err: unknown): boolean => /^(?:Error: )?(?:ENOENT|ENOTDIR): (?!.*, posix_spawn )/.test(textOf(err));

/** An error's words for a person: a missing file in plain words, anything else as it is. */
export const plainFileError = (err: unknown): string => (isFileGone(err) ? FILE_GONE : textOf(err));
