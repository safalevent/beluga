import { describe, expect, it } from 'vitest';
import { linkGoal } from '../packages/mac/src/components/graph/graph-model.js';

/** Drawing a beluga-graph: the layout request and answer, what lights up, and how tall it sits. */

describe('a node’s links', () => {
  it('goes nowhere for other schemes, climbing out, or a relative path with no workspace', () => {
    expect(linkGoal('javascript:alert(1)', '/w')).toEqual({ kind: 'none' });
    expect(linkGoal('file:///etc/passwd', '/w')).toEqual({ kind: 'none' });
    expect(linkGoal('../../etc/passwd', '/w')).toEqual({ kind: 'none' });
    expect(linkGoal('src/a.ts', undefined)).toEqual({ kind: 'none' });
  });
});
