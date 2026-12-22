import { describe, expect, it } from 'vitest';
import { controlOf, mergeProps } from '../packages/mac/src/components/preview/preview-model.js';
import type { Field } from '../src/shared/preview/shape.js';
import { fnMark, placeholderImage } from '../src/shared/preview/samples.js';

const f = (name: string, shape: Field['shape'], optional = false): Field => ({ name, optional, shape });
const choices = (...v: string[]): Field['shape'] => ({ kind: 'union', of: v.map((value) => ({ kind: 'literal', value })) });

describe('a live preview’s controls', () => {
  it('gives each prop the control its type calls for', () => {
    expect(controlOf(f('plan', choices('free', 'pro')), 'free')).toBe('choice');
    expect(controlOf(f('open', { kind: 'boolean' }), true)).toBe('switch');
    expect(controlOf(f('price', { kind: 'number' }), 3)).toBe('number');
    expect(controlOf(f('title', { kind: 'string' }), 'Hi')).toBe('text');
    expect(controlOf(f('description', { kind: 'string' }), 'Hi')).toBe('longText');
    expect(controlOf(f('accent', { kind: 'string' }), '#b8d4f0')).toBe('color');
    expect(controlOf(f('avatar', { kind: 'string' }), placeholderImage(0, 'MC'))).toBe('picture');
    expect(controlOf(f('avatarUrl', { kind: 'string' }), 'picture/2-LP.svg')).toBe('picture');
    expect(controlOf(f('onSelect', { kind: 'function' }), fnMark('onSelect'))).toBe('event');
    expect(controlOf(f('startsAt', { kind: 'date' }), undefined)).toBe('date');
    expect(controlOf(f('matrix', { kind: 'array', of: { kind: 'array', of: { kind: 'number' } } }), [[1]])).toBe('grid');
    expect(controlOf(f('rows', { kind: 'array', of: { kind: 'object', fields: [f('name', { kind: 'string' })] } }), [])).toBe('rows');
    expect(controlOf(f('meta', { kind: 'record', of: { kind: 'number' } }), {})).toBe('json');
    // A JavaScript prop: what it holds says.
    expect(controlOf(f('onClick', { kind: 'unknown' }), fnMark('onClick'))).toBe('event');
    expect(controlOf(f('count', { kind: 'unknown' }), 3)).toBe('number');
  });

  it('keeps what you set across a rebuild, takes new props, drops gone ones', () => {
    const fields = [f('a', { kind: 'string' }), f('b', { kind: 'number' }), f('c', { kind: 'boolean' })];
    const merged = mergeProps(fields, { a: 'fresh', b: 1, c: false }, { a: 'mine', b: 1, gone: true }, new Set(['a', 'gone', 'c']));
    expect(merged).toEqual({ a: 'mine', b: 1 });
  });
});
