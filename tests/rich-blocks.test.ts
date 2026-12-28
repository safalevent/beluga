import { describe, expect, it } from 'vitest';
import { readFileTree } from '../src/shared/render/file-tree.js';
import { prepareMath, splitInlineMath } from '../src/shared/render/math.js';

describe('file trees (BLG-89)', () => {
  it('leaves code and lists alone', () => {
    expect(readFileTree('const a = 1;\nconst b = 2;')).toBeUndefined();
    expect(readFileTree('- one\n- two\n  - three')).toBeUndefined();
    expect(readFileTree('├── only one')).toBeUndefined();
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
});

