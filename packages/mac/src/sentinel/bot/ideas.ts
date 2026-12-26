/** Whales people have: what each does, and the words that make one. Point at one and the box shows how it is said; a click writes it there. */
export const IDEAS: ReadonlyArray<{ readonly label: string; readonly say: string }> = [
  { label: 'Reads me the morning', say: 'Every weekday at 8, tell me what changed in my projects and what needs me first' },
  { label: 'Watches my site', say: 'When my website stops answering, tell me at once, and again when it is back' },
  { label: 'Fixes failing tests', say: 'When the tests fail on GitHub, find out why, fix it and open a pull request for me' },
  { label: 'Counts my revenue', say: 'Every morning at 8, keep yesterday’s Stripe revenue and show it on my dashboard' },
  { label: 'Sums up the week', say: 'Every Friday at 16:00, sum up the week: what shipped, what is stuck and what is next' },
  { label: 'Sorts my Downloads', say: 'When a PDF lands in Downloads, tell me in one line what it is and where it belongs' },
  { label: 'Reviews pull requests', say: 'When a pull request opens on GitHub, review it and tell me what I should look at' },
  { label: 'Answers new issues', say: 'When an issue opens on GitHub, find out what it is about and draft an answer for me' },
];
