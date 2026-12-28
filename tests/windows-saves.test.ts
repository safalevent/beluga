import { describe, expect, it } from 'vitest';
import { samePath } from '../src/workspaces/archive.js';

describe('one folder, however git writes it', () => {
  it('on Windows, either slash and any letter case', () => {
    expect(samePath('C:/Users/kay/wt', 'C:\\Users\\kay\\wt', 'win32')).toBe(true);
    expect(samePath('c:/users/KAY/wt/', 'C:\\Users\\kay\\wt', 'win32')).toBe(true);
    expect(samePath('C:/Users/kay/wt-2', 'C:\\Users\\kay\\wt', 'win32')).toBe(false);
  });

  it('elsewhere, as written', () => {
    expect(samePath('/tmp/wt/', '/tmp/wt', 'darwin')).toBe(true);
    expect(samePath('/tmp/WT', '/tmp/wt', 'darwin')).toBe(false);
  });
});
