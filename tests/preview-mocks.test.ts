import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { envPlaceholder, expandPublicEnv } from '../src/preview/vite.js';

/**
 * What a preview mocks so a component of a real app draws without a wrapper: the app's own
 * providers with sample values, props typed by a Zod schema, a key of a const object, a Set or a
 * Map, public env values, and the words for a server component.
 */

let root: string;
const w = (rel: string, text: string): void => {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), text);
};

beforeAll(() => {
  root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-mocks-')));
  w('app/package.json', '{"name":"app"}');
  w('app/src/toast.tsx', `export function ToastProvider({ children }: { children: ReactNode }) { return children; }
export function useToast() { const t = useContext(Ctx); if (!t) throw new Error("useToast outside ToastProvider"); return t; }
`);
  w('app/src/project.tsx', `export interface Project { name: string; panels: string[] }
export function ProjectProvider({ initial, children }: { initial: Project; children: ReactNode }) { useToast(); return children; }
export const useProject = () => { const p = useContext(Ctx); if (!p) throw new Error('useProject must be used within a ProjectProvider'); return p; };
`);
  w('app/src/Panel.tsx', "import { useProject } from './project';\nexport function Panel() { return useProject().name; }\n");
  w('app/src/Shell.tsx', "export function Shell() { return <ProjectProvider initial={p}><Panel /></ProjectProvider>; }\n");
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('samples the code can use as it does', () => {
  it('public env values are placeholders, never read', () => {
    expect(envPlaceholder('NEXT_PUBLIC_SUPABASE_URL')).toBe('http://localhost/preview');
    expect(envPlaceholder('NEXT_PUBLIC_SUPABASE_ANON_KEY')).toBe('preview-key');
    expect(expandPublicEnv('const u = process.env.NEXT_PUBLIC_API_URL; const k = import.meta.env.VITE_KEY; const s = process.env.DATABASE_URL; const m = process.env.NODE_ENV;')).toBe('const u = "http://localhost/preview"; const k = "preview-key"; const s = "http://localhost/preview"; const m = process.env.NODE_ENV;');
  });
});
