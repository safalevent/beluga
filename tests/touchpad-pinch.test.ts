import { describe, expect, it } from 'vitest';
import { graphPinchDelta } from '../packages/mac/src/lib/touchpad-pinch.js';

describe('a touchpad pinch over a graph, off a Mac', () => {
  it('counts ten times, as React Flow does on a Mac, both ways', () => {
    expect(graphPinchDelta(-3, 0)).toBe(-30);
    expect(graphPinchDelta(2.5, 0)).toBe(25);
  });

  it('leaves a mouse wheel’s notches as they are (Ctrl+wheel), in pixels or in lines', () => {
    expect(graphPinchDelta(-100, 0)).toBe(-100);
    expect(graphPinchDelta(66, 0)).toBe(66);
    expect(graphPinchDelta(3, 1)).toBe(3);
  });
});
