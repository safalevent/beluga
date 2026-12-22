import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ownProvidersFor } from '../src/preview/own-providers.js';
import { envPlaceholder, expandPublicEnv } from '../src/preview/vite.js';
import { findComponents } from '../src/shared/preview/props.js';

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

describe('the app’s own providers', () => {
  it('wrap the component with sample values, a provider that uses another inside it', () => {
    const list = ownProvidersFor(['app/src/Panel.tsx', 'app/src/project.tsx', 'app/src/toast.tsx'], root, path.join(root, 'app'));
    expect(list.map((p) => p.pkg)).toEqual(['own:ToastProvider', 'own:ProjectProvider']);
    const project = list[1]!;
    expect(project.imports[0]).toContain(`import { ProjectProvider as __Own1 } from ${JSON.stringify(path.join(root, 'app/src/project.tsx'))}`);
    expect(project.wrap('children')).toContain('"initial":{"name":"Mia Chen","panels":');
  });
});

describe('props typed by a Zod schema', () => {
  const src = `import { z } from 'zod';
const Link = z.object({ id: z.string(), email: z.string().default('') });
export const ProjectSchema = z.object({
  name: z.string().default('My panel'),
  rotation: z.union([z.literal(0), z.literal(90)]).default(0),
  kind: z.enum(['clock', 'weather']),
  links: z.preprocess((v) => (Array.isArray(v) ? v : []), z.array(Link)).default([]),
  stripe: z.object({ key: z.string() }).nullable().default(null),
  tags: z.string().array().optional(),
}).extend({ size: z.number().int().min(1) });
type Project = z.infer<typeof ProjectSchema>;
export function Card({ project }: { project: Project }) { return null; }
`;
  const fields = findComponents(src)[0]!.props;

  it('read as the shape the schema gives, its defaults kept', () => {
    const project = fields[0]!.shape;
    expect(project.kind).toBe('object');
    const byName = Object.fromEntries((project as unknown as { fields: Array<{ name: string; optional: boolean; fallback?: unknown; shape: { kind: string } }> }).fields.map((f) => [f.name, f]));
    expect(byName.name).toMatchObject({ optional: true, fallback: 'My panel', shape: { kind: 'string' } });
    expect(byName.kind!.shape).toEqual({ kind: 'union', of: [{ kind: 'literal', value: 'clock' }, { kind: 'literal', value: 'weather' }] });
    expect(byName.links!.shape.kind).toBe('array');
    expect(byName.stripe).toMatchObject({ optional: true, shape: { kind: 'object' } });
    expect(byName.tags!.shape.kind).toBe('array');
    expect(byName.size!.shape.kind).toBe('number');
  });
});

describe('samples the code can use as it does', () => {
  it('public env values are placeholders, never read', () => {
    expect(envPlaceholder('NEXT_PUBLIC_SUPABASE_URL')).toBe('http://localhost/preview');
    expect(envPlaceholder('NEXT_PUBLIC_SUPABASE_ANON_KEY')).toBe('preview-key');
    expect(expandPublicEnv('const u = process.env.NEXT_PUBLIC_API_URL; const k = import.meta.env.VITE_KEY; const s = process.env.DATABASE_URL; const m = process.env.NODE_ENV;')).toBe('const u = "http://localhost/preview"; const k = "preview-key"; const s = "http://localhost/preview"; const m = process.env.NODE_ENV;');
  });
});
