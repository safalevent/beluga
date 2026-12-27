import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { ProjectEnv } from '../src/factory/project-env.js';

it('reads a pasted .env as the app does, and gives back what it kept', () => {
  const env = new ProjectEnv(mkdtempSync(path.join(os.tmpdir(), 'project-env-')));
  env.importText('p', 'DB="postgres://db/app" # prod\nPLAIN=value # note\nDIR="C:\\\\new"\nPEM="a\\nb"\nHASH="x \\" # y"');
  env.set('p', 'SET', 'C:\\new "q" # z\nend');
  expect(env.envFor('p')).toEqual({ DB: 'postgres://db/app', PLAIN: 'value', DIR: 'C:\\new', PEM: 'a\nb', HASH: 'x " # y', SET: 'C:\\new "q" # z\nend' });
});
