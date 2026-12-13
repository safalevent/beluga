import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * B2-134: a daemon with no console of its own (the lab, a service) gives every console program it
 * starts a new window on Windows, unless it starts it with windowsHide (Node then passes
 * CREATE_NO_WINDOW). git runs all the time, and gh and other helpers run git too, so every program
 * the engine starts in the background passes it. Left out: src/cli (it runs in your own terminal)
 * and os-open's spawnOptions, which must show what it opens.
 */

const sources = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
  const p = path.join(dir, name);
  return statSync(p).isDirectory() ? sources(p) : p.endsWith('.ts') ? [p] : [];
});

const START = /(?<![.\w])(execFile|execFileSync|spawn|spawnSync)\(/g;

/** The call's own text, up to its closing parenthesis. */
function callText(text: string, from: number): string {
  let depth = 0;
  for (let i = from; i < text.length; i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')' && --depth === 0) return text.slice(from, i + 1);
  }
  return text.slice(from);
}

describe('no console window for what the engine starts', () => {
  it('every child process the engine starts passes windowsHide: true', () => {
    const missing: string[] = [];
    let gitStarts = 0;
    for (const file of sources('src')) {
      if (file.startsWith(path.join('src', 'cli') + path.sep)) continue;
      const text = readFileSync(file, 'utf8');
      if (!text.includes('child_process')) continue;
      for (const m of text.matchAll(START)) {
        // Words about spawn in a comment start nothing.
        const line = text.slice(text.lastIndexOf('\n', m.index) + 1, m.index);
        if (/^\s*(\*|\/\/)/.test(line)) continue;
        const call = callText(text, m.index! + m[1]!.length);
        if (call.startsWith("('git'")) gitStarts++;
        if (call.includes('spawnOptions(')) continue;
        if (!/windowsHide:\s*true/.test(call)) missing.push(`${file}:${text.slice(0, m.index).split('\n').length}`);
      }
    }
    expect(gitStarts).toBeGreaterThan(20);
    expect(missing).toEqual([]);
  });
});
