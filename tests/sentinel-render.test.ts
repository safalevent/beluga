import { describe, expect, it } from 'vitest';
import { render } from '../src/core/sentinel/render.js';
import { accessAllows, stepRefusal } from '../src/core/sentinel/model.js';

/** Templates, the sentences every screen shows, and the state slice. */

const ctx = {
  trigger: { kind: 'schedule', summary: 'Every day at 7:00', payload: { n: 1 } },
  previous: 'the last output',
  steps: { 'Read what changed': 'three commits', Tests: 'all green' },
  project: { name: 'bob-api', path: '/code/bob-api' },
  date: 'Mon 26 Oct 2026',
  sentinel: 'Morning brief',
  tasks: 'BOB-1 · Todo · Fix login',
  worktrees: 'bob-api/add-auth',
  plans: 'Payments launch · active',
};

describe('render', () => {
  it('fills every template', () => {
    expect(render('{{whale}} on {{date}} for {{project}} ({{project.path}}): {{trigger}}', ctx)).toBe('Morning brief on Mon 26 Oct 2026 for bob-api (/code/bob-api): Every day at 7:00');
    expect(render('{{trigger.json}}', ctx)).toBe('{\n  "n": 1\n}');
    expect(render('before: {{ previous }}', ctx)).toBe('before: the last output');
    expect(render('{{steps.Read what changed}} / {{steps.tests}}', ctx)).toBe('three commits / all green');
    expect(render('{{tasks}}\n{{worktrees}}\n{{plans}}', ctx)).toBe('BOB-1 · Todo · Fix login\nbob-api/add-auth\nPayments launch · active');
  });
});

describe('access', () => {
  it('Look reads; Work changes code in a worktree; Ship merges', () => {
    expect(accessAllows('look', 'claude', 'project')).toBe(true);
    expect(accessAllows('look', 'claude', 'worktree')).toBe(false);
    expect(accessAllows('work', 'pr')).toBe(true);
    expect(accessAllows('work', 'merge')).toBe(false);
    expect(accessAllows('ship', 'merge')).toBe(true);
    expect(stepRefusal('look', 'merge')).toBe('Needs Ship access');
    expect(stepRefusal('ship', 'merge')).toBeUndefined();
  });
});
