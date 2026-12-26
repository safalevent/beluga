import type { CreatureTint } from '../../shared/creature.js';
import type { Tile } from './dashboard-model.js';

/**
 * Dashboards to start from (docs/sentinel.md §10): what each shows, and the sentinels that fill it,
 * by their recipe. One you have already is used; one you don't is made with it, asleep. Browser-safe.
 */

/** A tile that names its sentinel by recipe. */
export type RecipeTile = Pick<Tile, 'kind' | 'title' | 'width' | 'height' | 'goal' | 'chart' | 'by'> & {
  /** The recipe of who fills it, and the number of its it shows. */
  readonly of?: string;
  readonly metric?: string;
  /** Several numbers of that one. */
  readonly metrics?: readonly string[];
};

export interface DashboardRecipe {
  readonly id: string;
  readonly name: string;
  /** What you see on it, in one line. */
  readonly line: string;
  readonly tint: CreatureTint;
  readonly tiles: readonly RecipeTile[];
}

export const DASHBOARD_RECIPES: readonly DashboardRecipe[] = [
  {
    id: 'money',
    name: 'Money',
    line: 'What came in, how far to your goal, and what went wrong',
    tint: 'sage',
    tiles: [
      { kind: 'goal', of: 'stripe-revenue', metric: 'revenue', goal: 5000, width: 2, title: 'Today’s goal' },
      { kind: 'number', of: 'stripe-revenue', metric: 'new-subscriptions', width: 2 },
      { kind: 'number', of: 'stripe-revenue', metric: 'failed-payments', width: 2 },
      { kind: 'series', of: 'stripe-revenue', metrics: ['revenue'], chart: 'area', width: 4, title: 'Revenue over time' },
      { kind: 'says', of: 'stripe-revenue', width: 2 },
      { kind: 'days', of: 'stripe-revenue', metric: 'revenue', width: 6, height: 2, title: 'Every day' },
    ],
  },
  {
    id: 'site',
    name: 'My Site',
    line: 'Is it up, is it fast, and since when',
    tint: 'lagoon',
    tiles: [
      { kind: 'number', of: 'site-speed', metric: 'home', width: 2, title: 'Home page' },
      { kind: 'says', of: 'uptime-guard', width: 4 },
      { kind: 'series', of: 'site-speed', metrics: ['home'], chart: 'line', width: 6, title: 'Load time' },
      { kind: 'days', of: 'uptime-guard', width: 4, height: 2, title: 'When something happened' },
      { kind: 'next', width: 2, height: 2 },
    ],
  },
  {
    id: 'audience',
    name: 'Audience',
    line: 'Who follows you, and the next round number',
    tint: 'plum',
    tiles: [
      { kind: 'goal', of: 'youtube-subscribers', metric: 'subscribers', goal: 15_000, width: 2, title: 'Subscribers' },
      { kind: 'number', of: 'youtube-subscribers', metric: 'views', width: 2 },
      { kind: 'says', of: 'youtube-subscribers', width: 2 },
      { kind: 'series', of: 'youtube-subscribers', metrics: ['subscribers'], chart: 'area', width: 6, title: 'How it grows' },
    ],
  },
  {
    id: 'code',
    name: 'Code',
    line: 'What is open, what broke, and who is on it',
    tint: 'navy',
    tiles: [
      { kind: 'number', of: 'open-issues-prs', metric: 'prs', width: 2 },
      { kind: 'number', of: 'open-issues-prs', metric: 'issues', width: 2 },
      { kind: 'says', of: 'nightly-tests', width: 2 },
      { kind: 'status', width: 3, height: 2 },
      { kind: 'days', of: 'nightly-tests', width: 3, height: 2, title: 'The nights' },
    ],
  },
  {
    id: 'today',
    name: 'Today',
    line: 'What needs you, who is next, and how everyone is doing',
    tint: 'sand',
    tiles: [
      { kind: 'says', of: 'morning-brief', width: 6 },
      { kind: 'status', width: 4, height: 2 },
      { kind: 'next', width: 2, height: 2 },
    ],
  },
];
