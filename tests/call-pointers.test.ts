import { describe, expect, it } from 'vitest';
import { parseStage } from '../src/shared/calls.js';

describe('pointers glide on the others’ screens (BLG-733)', () => {
  it('Beluga says it has the fast pointer channel; older ones don’t, and get pointers the old way', () => {
    expect(parseStage('{"k":"streams","by":"a","cam":"c1","pointers":true}')).toMatchObject({ pointers: true });
    expect(parseStage('{"k":"streams","by":"a","cam":"c1"}')).not.toHaveProperty('pointers');
  });
});
