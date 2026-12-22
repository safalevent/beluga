import postcss from 'postcss';
import { describe, expect, it } from 'vitest';
import { touchReveal } from '../packages/mac/touch-reveal.js';

const run = (css: string): string => postcss([touchReveal()]).process(css, { from: 'x.module.css' }).css;
/** The rules the pass added for touch screens, as one line each. */
const touchRules = (css: string): string[] => {
  const out: string[] = [];
  postcss.parse(run(css)).walkAtRules('media', (media) => {
    if (media.params !== '(hover: none)') return;
    media.walkRules((rule) => {
      out.push(`${rule.selector} { ${rule.nodes.map((d) => d.toString()).join('; ')} }`);
    });
  });
  return out;
};

describe('touch screens see what a pointer reveals on hover (BLG-6)', () => {
  it('shows a child the parent reveals on hover', () => {
    expect(touchRules('.message .hoverActions { opacity: 0 } .message:hover .hoverActions { opacity: 1 }')).toEqual(['.message:is(:hover, *) .hoverActions { opacity: 1 }']);
  });

  it('keeps the other selectors of the list (focus-within already works on touch)', () => {
    expect(touchRules('.row:hover .acts, .row:focus-within .acts { visibility: visible; pointer-events: auto }')).toEqual(['.row:is(:hover, *) .acts { visibility: visible; pointer-events: auto }']);
  });
});
