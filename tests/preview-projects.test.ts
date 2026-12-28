import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { aliasesOf, resolveImport, sourceLoader, stripJsonc } from '../src/preview/project.js';
import { componentsOf } from '../src/shared/preview/components.js';
import type { Field, Shape } from '../src/shared/preview/shape.js';

/**
 * Previews of real projects (BLG-826): types imported from other files, Vue and Svelte components,
 * Next.js's modules, the project's provider wrapper, Tailwind; and a missing provider said plainly.
 */

const brief = (s: Shape): string => (s.kind === 'union' ? s.of.map(brief).join('|') : s.kind === 'literal' ? JSON.stringify(s.value) : s.kind === 'array' ? `${brief(s.of)}[]` : s.kind === 'object' ? `{${s.fields.map((f) => f.name).join(',')}}` : s.kind);
const props = (fields: readonly Field[]): Record<string, string> => Object.fromEntries(fields.map((f) => [`${f.name}${f.optional ? '?' : ''}`, `${brief(f.shape)}${f.fallback !== undefined ? ` = ${JSON.stringify(f.fallback)}` : ''}`]));

const REACT = path.resolve('packages/mac/node_modules');
const haveReact = existsSync(path.join(REACT, 'react-dom'));

let root: string;
beforeAll(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'beluga-projects-'));
  mkdirSync(path.join(root, 'src', 'lib'), { recursive: true });
  if (haveReact) symlinkSync(REACT, path.join(root, 'node_modules'));
  writeFileSync(path.join(root, 'tsconfig.json'), '{ // aliases\n "compilerOptions": { "baseUrl": ".", "paths": { "~/*": ["./src/*"], }, }, }\n');
  writeFileSync(path.join(root, 'src', 'lib', 'types.ts'), "export interface User { name: string; email: string }\nexport type Tone = 'sky' | 'rose';\n");
  writeFileSync(path.join(root, 'src', 'lib', 'index.ts'), "export * from './types';\n");
  writeFileSync(path.join(root, 'src', 'Card.tsx'), "import type { User } from './lib/types';\nimport { type Tone } from '~/lib';\nexport default function Card({ user, tone }: { user: User; tone: Tone }) { return <b className={tone}>{user.name}</b> }\n");
  writeFileSync(path.join(root, 'src', 'theme.tsx'), "import { createContext, useContext } from 'react';\nconst T = createContext<string | null>(null);\nexport const ThemeProvider = ({ children }: { children: React.ReactNode }) => <T.Provider value=\"#c4a7f5\">{children}</T.Provider>;\nexport function useTheme() { const t = useContext(T); if (!t) throw new Error('useTheme must be used within ThemeProvider'); return t; }\n");
  writeFileSync(path.join(root, 'src', 'Themed.tsx'), "import { useTheme } from './theme';\nexport default function Themed({ label }: { label: string }) { return <i style={{ color: useTheme() }}>{label}</i> }\n");
  writeFileSync(path.join(root, 'src', 'NextCard.tsx'), "import Image from 'next/image';\nimport Link from 'next/link';\nimport { Inter } from 'next/font/google';\nimport { useRouter } from 'next/navigation';\nconst inter = Inter({ subsets: ['latin'] });\nexport default function NextCard({ title }: { title: string }) { const r = useRouter(); return <div className={inter.className}><Image src=\"/a.png\" alt=\"\" width={4} height={4} /><Link href=\"/p\">{title}</Link><button onClick={() => r.push('/x')}>Go</button></div> }\n");
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('types from the project’s other files', () => {
  it('follows relative imports, tsconfig aliases and re-exports, inside the worktree only', () => {
    expect(aliasesOf(root).map((a) => a.prefix)).toEqual(['~/']);
    expect(resolveImport(root, path.join(root, 'src', 'Card.tsx'), '~/lib')).toBe(realpathSync(path.join(root, 'src', 'lib', 'index.ts')));
    expect(resolveImport(root, path.join(root, 'src', 'Card.tsx'), '../../outside')).toBeUndefined();
    const card = componentsOf(path.join(root, 'src', 'Card.tsx'), "import type { User } from './lib/types';\nimport { type Tone } from '~/lib';\nexport default function Card({ user, tone }: { user: User; tone: Tone }) { return null }", sourceLoader(root, path.join(root, 'src', 'Card.tsx')));
    expect(props(card[0]!.props)).toEqual({ user: '{name,email}', tone: '"sky"|"rose"' });
  });

  it('reads a Next.js tsconfig (globs and aliases with stars, comments, trailing commas), extends, and .js imports', () => {
    expect(JSON.parse(stripJsonc('{ // c\n "compilerOptions": { /* x */ "paths": { "@/*": ["./*"], }, },\n "include": ["**/*.ts", "**/*.tsx"], }'))).toEqual({ compilerOptions: { paths: { '@/*': ['./*'] } }, include: ['**/*.ts', '**/*.tsx'] });
    const next = mkdtempSync(path.join(os.tmpdir(), 'beluga-next-'));
    try {
      mkdirSync(path.join(next, 'lib'));
      writeFileSync(path.join(next, 'tsconfig.base.json'), '{ "compilerOptions": { "paths": { "@/*": ["./*"] } } }');
      writeFileSync(path.join(next, 'tsconfig.json'), '{ "extends": "./tsconfig.base.json", "include": ["**/*.ts"] }');
      writeFileSync(path.join(next, 'lib', 'user.ts'), 'export interface User { name: string }');
      expect(aliasesOf(next).map((a) => a.prefix)).toEqual(['@/']);
      expect(resolveImport(next, path.join(next, 'page.tsx'), '@/lib/user')).toBe(realpathSync(path.join(next, 'lib', 'user.ts')));
      expect(resolveImport(next, path.join(next, 'page.tsx'), './lib/user.js')).toBe(realpathSync(path.join(next, 'lib', 'user.ts')));
    } finally {
      rmSync(next, { recursive: true, force: true });
    }
  });
});

describe('Vue and Svelte components', () => {
  it('reads Vue’s typed props, their defaults and its events', () => {
    const vue = `<script setup lang="ts">\nconst p = withDefaults(defineProps<{ title: string; size?: 'sm' | 'md' }>(), { size: 'md' });\nconst emit = defineEmits<{ select: [id: string] }>();\n</script><template><b>{{ title }}</b></template>`;
    const [c] = componentsOf('src/price-card.vue', vue);
    expect(c!.name).toBe('PriceCard');
    expect(props(c!.props)).toEqual({ title: 'string', 'size?': '"sm"|"md" = "md"', 'onSelect?': 'function' });
  });
});

