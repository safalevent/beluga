import { describe, expect, it } from 'vitest';
import { readFileTree } from '../src/shared/render/file-tree.js';
import { readJson } from '../src/shared/render/json-tree.js';
import { isTerminal, parseAnsi } from '../src/shared/render/terminal.js';
import { prepareMath, splitInlineMath } from '../src/shared/render/math.js';
import { mermaidToSpec } from '../src/shared/render/mermaid.js';
import { parseGraph } from '../src/shared/graph-spec.js';
import { stripCode } from '../src/companion/strip.js';
import { texToSvg, withMath } from '../src/companion/math-svg.js';

describe('file trees (BLG-89)', () => {
  it('reads tree output with a root, notes and depth', () => {
    const t = readFileTree(['src/', '├── index.ts        # entry', '├── lib/', '│   ├── a.ts', '│   └── b.ts  ← new', '└── README.md', '', '2 directories, 4 files'].join('\n'))!;
    expect(t.summary).toBe('2 directories, 4 files');
    expect(t.roots).toHaveLength(1);
    const [src] = t.roots;
    expect(src!.name).toBe('src');
    expect(src!.children.map((c) => c.name)).toEqual(['index.ts', 'lib', 'README.md']);
    expect(src!.children[0]!.note).toBe('entry');
    expect(src!.children[1]!.dir).toBe(true);
    expect(src!.children[1]!.children[1]).toMatchObject({ name: 'b.ts', note: 'new', dir: false });
    expect([t.dirs, t.files]).toEqual([2, 4]);
  });

  it('leaves code and lists alone', () => {
    expect(readFileTree('const a = 1;\nconst b = 2;')).toBeUndefined();
    expect(readFileTree('- one\n- two\n  - three')).toBeUndefined();
    expect(readFileTree('├── only one')).toBeUndefined();
  });
});

describe('JSON (BLG-90)', () => {
  it('reads JSON and JSONC, and not other text', () => {
    expect(readJson('{"a": [1, 2]}')!.value).toEqual({ a: [1, 2] });
    expect(readJson('{\n  // a comment\n  "a": 1, /* more */\n  "b": "x // not a comment",\n}')!.value).toEqual({ a: 1, b: 'x // not a comment' });
    expect(readJson('{"a": ')).toBeUndefined();
    expect(readJson('42')).toBeUndefined();
  });
});

describe('terminal output (BLG-92)', () => {
  it('draws ANSI colors instead of showing them', () => {
    const [line] = parseAnsi('\x1b[1;31mFAIL\x1b[0m src/a.test.ts');
    expect(line).toEqual([{ text: 'FAIL', bold: true, fg: 'red' }, { text: ' src/a.test.ts' }]);
    // Written out, as Claude types them.
    expect(parseAnsi('\\x1b[32mok\\x1b[0m')[0]).toEqual([{ text: 'ok', fg: 'green' }]);
    expect(parseAnsi('\x1b[38;5;196mx')[0]![0]!.fg).toMatch(/^#/);
    // A progress bar's line shows what it wrote last.
    expect(parseAnsi('10%\r50%\r100%')[0]).toEqual([{ text: '100%' }]);
  });

  it('tells a session from a script', () => {
    expect(isTerminal('console', 'anything')).toBe(true);
    expect(isTerminal('bash', '$ npm test\n 3 passed')).toBe(true);
    expect(isTerminal('bash', '$ npm i\n$ npm test')).toBe(false);
    expect(isTerminal('bash', 'npm install\nnpm test')).toBe(false);
    expect(isTerminal('ts', '$ x')).toBe(false);
  });
});

describe('math (BLG-91)', () => {
  it('keeps prices as words', () => {
    expect(splitInlineMath('it costs $5 and $10')).toEqual([{ text: 'it costs $5 and $10' }]);
    expect(splitInlineMath('$5-$10 or $x^2$')).toEqual([{ text: '$5-$10 or ' }, { tex: 'x^2' }]);
    expect(splitInlineMath('`$HOME` and $a$')).toEqual([{ text: '`$HOME` and ' }, { tex: 'a' }]);
  });

  it('keeps shell outside code as words', () => {
    const sh = `DBP=$(cat db-port); cd web && X=1 DBP=$(cat db-port); S=$(openssl rand -hex 24); printf '%s' "$S" > f`;
    expect(splitInlineMath(sh)).toEqual([{ text: sh }]);
    expect(splitInlineMath('x=$a$ and ${HOME} or $f$(x)')).toEqual([{ text: 'x=$a$ and ${HOME} or $f$(x)' }]);
    expect(splitInlineMath('so $a+b$, then ($c$)')).toEqual([{ text: 'so ' }, { tex: 'a+b' }, { text: ', then (' }, { tex: 'c' }, { text: ')' }]);
  });

  it('leaves dollars in code spans alone, however many backticks they use', () => {
    // A table that once turned the rest of an answer into one red KaTeX error.
    const table = [
      '| Claude writes | Draw it as |',
      '|---|---|',
      '| ` ```diff ` blocks | A diff view |',
      '| ` ```mermaid ` | A graph |',
      '| ` ```json ` (large) | A JSON explorer |',
      '| `$…$` / `$$…$$` | Rendered math |',
      '| Terminal output | A log view |',
      '',
      'Screenshots in `.beluga/scratch/` shown inline.',
    ].join('\n');
    expect(prepareMath(table)).toBe(table);
    expect(prepareMath('`` a ` $$ b `` and $x$')).toBe('`` a ` $$ b `` and $x$');
    expect(splitInlineMath('` ```sh ` then $a$')).toEqual([{ text: '` ```sh ` then ' }, { tex: 'a' }]);
    expect(splitInlineMath('`` `$x$` ``')).toEqual([{ text: '`` `$x$` ``' }]);
  });

  it('typesets for the phone', () => {
    const svg = texToSvg('\\frac{a}{b}', true)!;
    expect(svg.svg).toMatch(/^<svg/);
    expect(svg.svg).toContain('currentColor');
    expect(svg.w).toBeGreaterThan(0);
    expect(texToSvg('\\frac{', false)).toBeNull();
    const prose = withMath(stripCode('Area $\\pi r^2$, price $5.\n\n$$\nx^2\n$$'));
    expect(Object.keys(prose.math ?? {}).sort()).toEqual(['Dx^2', 'I\\pi r^2']);
  });
});

describe('mermaid drawn our way (BLG-88)', () => {
  it('reads a flowchart as a graph', () => {
    const r = mermaidToSpec('flowchart LR\n  A[Web app] -->|POST /login| B(API)\n  B --> C[(Postgres)] & D{OK?}\n  subgraph backend [Backend]\n    B\n    C\n  end\n  D -.-> A');
    expect(r?.kind).toBe('graph');
    const g = parseGraph(JSON.stringify(r!.spec));
    expect(g.ok).toBe(true);
    if (!g.ok) return;
    expect(g.graph.direction).toBe('right');
    expect(g.graph.nodes.find((n) => n.id === 'C')).toMatchObject({ type: 'database', group: 'backend', label: 'Postgres' });
    expect(g.graph.nodes.find((n) => n.id === 'D')!.type).toBe('decision');
    expect(g.graph.edges.map((e) => `${e.from}->${e.to}`)).toEqual(['A->B', 'B->C', 'B->D', 'D->A']);
    expect(g.graph.edges[0]!.label).toBe('POST /login');
    expect(g.graph.edges[3]!.kind).toBe('async');
  });

  it('reads sequence, state, ER and class diagrams', () => {
    const seq = mermaidToSpec('sequenceDiagram\n  actor U as User\n  U->>API: login\n  API-->>U: token');
    expect(parseGraph(JSON.stringify(seq!.spec))).toMatchObject({ ok: true, graph: { steps: [{ title: '1. User → API' }, { title: '2. API → User' }] } });
    const st = mermaidToSpec('stateDiagram-v2\n  [*] --> Idle\n  Idle --> Busy : start\n  Busy --> [*]');
    expect(parseGraph(JSON.stringify(st!.spec)).ok).toBe(true);
    const er = mermaidToSpec('erDiagram\n  CUSTOMER ||--o{ ORDER : places\n  ORDER {\n    string id PK\n    string customer_id FK\n  }');
    const erg = parseGraph(JSON.stringify(er!.spec));
    expect(erg.ok && erg.graph.nodes.find((n) => n.id === 'ORDER')!.fields).toEqual([{ name: 'id', type: 'string', key: 'pk' }, { name: 'customer_id', type: 'string', key: 'fk' }]);
    const cls = mermaidToSpec('classDiagram\n  Animal <|-- Duck\n  class Duck {\n    +swim()\n  }');
    const clg = parseGraph(JSON.stringify(cls!.spec));
    expect(clg.ok && clg.graph.edges[0]).toMatchObject({ from: 'Duck', to: 'Animal', label: 'extends' });
  });
});

describe('which block a fence is', () => {
  it('sends them to the phone (1.9)', () => {
    const p = stripCode('Look:\n\n```\nsrc/\n├── a.ts\n└── b.ts\n```\n\n```json\n{"a":1}\n```\n\n```mermaid\ngraph LR\nA-->B\n```\n\n```ts\nconst x = 1\n```');
    expect(p.code.map((c) => [c.lang, c.block?.kind])).toEqual([
      [undefined, 'tree'],
      ['json', 'json'],
      ['beluga-graph', 'graph'],
      ['ts', undefined],
    ]);
  });
});

