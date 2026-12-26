import type { Bot, TriggerKind } from '../../../../src/core/sentinel/model.js';

/**
 * The tour's Sentinel step (BLG-1807): a few sentinels as you would meet them. What you tell one in
 * a sentence, what brings it back, and what it found with something to tap. Pure words; the
 * characters are the app's own.
 */
export interface TourAnswer {
  /** On its button. */
  readonly label: string;
  /** What it says once you tapped it. */
  readonly then: string;
}

export interface TourSentinel {
  readonly id: string;
  readonly bot: Bot;
  /** Its job, under its name. */
  readonly job: string;
  readonly you: string;
  readonly gotIt: string;
  readonly trigger: TriggerKind;
  /** The moment it comes back, and why. */
  readonly moment: string;
  readonly found: string;
  /** What it is about, shown with it. */
  readonly number?: { readonly label: string; readonly value: string; readonly change: string; readonly points: readonly number[] };
  /** What you can tap, the likeliest first. */
  readonly answers: readonly TourAnswer[];
}

export const TOUR_SENTINELS: readonly TourSentinel[] = [
  {
    id: 'brief',
    bot: { name: 'Chipper Orla', species: 'humpback', tint: 'steel', wears: 'glasses' },
    job: 'Morning brief',
    you: 'Every morning at 7, tell me what changed.',
    gotIt: 'Got it. See you at 7:00.',
    trigger: 'schedule',
    moment: 'Tomorrow at 7:00',
    found: 'Good morning. Three pull requests are in, and the checkout test started to fail. Shall I look into it?',
    answers: [
      { label: 'Look Into It', then: 'On it. I’ll be back with a fix.' },
      { label: 'Leave It', then: 'All right. More tomorrow.' },
    ],
  },
  {
    id: 'ci',
    bot: { name: 'Tinkering Bob', species: 'commerson', tint: 'coal', wears: 'hardhat' },
    job: 'Fixes the build',
    you: 'When the tests fail on GitHub, fix them.',
    gotIt: 'Got it. I’m watching.',
    trigger: 'github',
    moment: 'Thursday, the tests fail on GitHub',
    found: 'A test timed out. It’s fixed in #52, and every check is green. Merge it?',
    answers: [
      { label: 'Merge', then: 'Merged. Main is green again.' },
      { label: 'Not Now', then: 'It waits for you in #52.' },
    ],
  },
  {
    id: 'revenue',
    bot: { name: 'Fizzy Luna', species: 'bottlenose', tint: 'lagoon' },
    job: 'Daily revenue',
    you: 'Tell me every day what we made.',
    gotIt: 'Got it. I’ll keep the numbers, too.',
    trigger: 'schedule',
    moment: 'Friday at 8:00',
    found: 'Your best day this month. Where do you want to see this?',
    number: { label: 'Revenue', value: '$3,412', change: '+$232', points: [2410, 2620, 2540, 2905, 2760, 3110, 3180, 3412] },
    answers: [
      { label: 'On My Dashboard', then: 'Done. It changes every morning.' },
      { label: 'On My Desktop', then: 'Done. Drag it where you like.' },
    ],
  },
  {
    id: 'site',
    bot: { name: 'Vibing Walter', species: 'river', tint: 'rose', wears: 'headphones' },
    job: 'Site watch',
    you: 'Tell me the moment my site goes down.',
    gotIt: 'Got it. I’ll keep an ear out.',
    trigger: 'uptime',
    moment: 'Sunday at 3:16, the site stops answering',
    found: 'Down for four minutes, right after a deploy. It’s back. Shall I watch every deploy?',
    answers: [
      { label: 'Yes, Watch Them', then: 'Good. I’ll stay an hour after each one.' },
      { label: 'No, Leave It', then: 'All right, I’ll leave it as it is.' },
    ],
  },
  {
    id: 'files',
    bot: { name: 'Plumpy Pip', species: 'calf', tint: 'butter', wears: 'propeller' },
    job: 'Sorts my files',
    you: 'When an invoice lands in Downloads, file it.',
    gotIt: 'Got it. I’ll keep an eye on the folder.',
    trigger: 'computer',
    moment: 'A file lands in Downloads',
    found: 'invoice-0142.pdf just came in. Move it to Invoices 2026?',
    answers: [
      { label: 'Yes, Always', then: 'Moved. I’ll do it every time.' },
      { label: 'Just This One', then: 'Moved. I’ll ask again next time.' },
    ],
  },
];
