import { inApp } from './boot.js';

/**
 * Save as…: text the window made (a table as CSV or JSON) written to a file you pick. In the app
 * the native shell shows the Save panel and writes the file (src-tauri/src/export.rs); in a
 * browser (development) it downloads. The path it went to, or undefined when you cancelled.
 */
export const saveTextAs = (name: string, contents: string): Promise<string | undefined> => save(name, contents, false);

/** The same for a file that isn't text (a picture): its bytes in base64. */
export const saveBytesAs = (name: string, base64: string): Promise<string | undefined> => save(name, base64, true);

async function save(name: string, contents: string, base64: boolean): Promise<string | undefined> {
  if (inApp()) {
    const { invoke } = await import('@tauri-apps/api/core');
    return (await invoke<string | null>('save_export', { name, contents, base64 })) ?? undefined;
  }
  const url = URL.createObjectURL(base64 ? new Blob([Uint8Array.from(atob(contents), (c) => c.charCodeAt(0))]) : new Blob([contents], { type: 'text/plain;charset=utf-8' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return name;
}
