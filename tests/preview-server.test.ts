import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeBundler } from '../src/preview/bundle.js';

/**
 * Whole pages in a preview (BLG-1269): server components drawn as they wait, and server data
 * (databases, Supabase, Prisma, Stripe) answered with sample records shaped like each client's.
 */

const REACT = path.resolve('packages/mac/node_modules');
const haveReact = existsSync(path.join(REACT, 'react'));
let root: string;

describe.skipIf(!haveReact)('a server component, built', () => {
  beforeAll(() => {
    root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-server-')));
    symlinkSync(REACT, path.join(root, 'node_modules'));
    mkdirSync(path.join(root, 'app'));
    writeFileSync(path.join(root, 'app/db.ts'), "import { createClient } from '@supabase/supabase-js';\nexport const db = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);\n");
    writeFileSync(path.join(root, 'app/List.tsx'), "import { db } from './db';\nexport async function List() { const { data } = await db.from('files').select('*'); return <ul>{data.map((f: any) => <li key={f.id}>{f.name}</li>)}</ul>; }\n");
    writeFileSync(path.join(root, 'app/page.tsx'), "import { List } from './List';\nexport default async function Page() { return <main><h1>Files</h1><List /></main>; }\n");
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it('mocks its data, never bundles a client, and draws async parts through the runtime', async () => {
    const b = await makeBundler(root, path.join(root, 'app/page.tsx'), 'app/page.tsx', { framework: 'react', pick: 'default' });
    const out = await b.build();
    await b.dispose();
    if (!out.ok) throw new Error(out.problem.title);
    // The client is the stand-in; env names are placeholders; project JSX goes through the preview's server().
    expect(out.bundle.js).toContain('function answer(');
    expect(out.bundle.js).not.toContain('SUPABASE_SERVICE_ROLE_KEY');
    expect(out.bundle.js).toContain('__belugaPreview.server');
    expect(out.bundle.server).toEqual([]);
  });
});
