import { useLayoutEffect } from 'react';
import w from './write-in.module.css';
import { reducedMotion } from '../lib/reduced-motion.js';
import { flownIn } from './flight.js';
import { BLUR_MAX_WORDS, bubbleGrowth, MAX_MS, shouldWriteIn, stepMs, WORD_MS, writeInMs, type WrittenLine } from './write-in-model.js';

/**
 * A message a button sent for you (a suggestion, a quick action, "Ask Claude"), written in
 * instead of popping up: its words come one after another, from the first to the last, as if
 * written quickly, and the bubble grows with them (as wide as the first word, out along the first
 * line, then a line taller at a time). Nothing moves the layout: the row has its full size from
 * the first frame, and the bubble's growing shape is a clip. A message you typed flies from the box instead (flight.ts); this is for
 * the ones no flight claimed.
 *
 * The words are drawn by a copy of the bubble laid over it (words in CSS ::before, so the page
 * has the text once) while the real words wait unseen underneath; the copy goes when it's done.
 * React's own nodes are never changed.
 */

const WRITING = w.writing ?? 'writing';
const COPY = w.copy ?? 'copy';
const WORD = w.word ?? 'word';
const STILL = w.still ?? 'still';
const PLAIN = w.plain ?? 'plain';
const GO = w.go ?? 'go';
/** Longer than this (a pasted log), it just fades in: thousands of pieces would cost more than they show. */
const MAX_CHARS = 20_000;

/** Messages written in already, so a row that mounts again (the list is virtual) doesn't replay it. */
const written = new Set<string>();

/** A copy of the bubble whose words are separate pieces, each drawn by CSS; returns it and its count of words. */
function copyOf(bubble: HTMLElement): { copy: HTMLElement; words: HTMLElement[] } {
  const copy = bubble.cloneNode(true) as HTMLElement;
  const walker = document.createTreeWalker(copy, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) texts.push(n as Text);
  const words: HTMLElement[] = [];
  for (const t of texts) {
    if (!t.data) continue;
    const frag = document.createDocumentFragment();
    // Each word keeps the spaces after it, so lines wrap where the real ones do.
    for (const part of t.data.match(/\s+|\S+\s*/g) ?? []) {
      const span = document.createElement('span');
      span.dataset.text = part;
      if (/\S/.test(part)) {
        span.className = WORD;
        words.push(span);
      } else span.className = w.space ?? 'space';
      frag.appendChild(span);
    }
    t.replaceWith(frag);
  }
  for (const el of [copy, ...copy.querySelectorAll<HTMLElement>('[id],[title]')]) {
    el.removeAttribute('id');
    el.removeAttribute('title');
  }
  copy.removeAttribute('data-bubble');
  copy.classList.add(COPY);
  copy.setAttribute('aria-hidden', 'true');
  return { copy, words };
}

/** The seen words' lines, in the bubble's coordinates, with when each line's last word starts. */
function linesOf(seen: ReadonlyArray<{ rect: DOMRect; at: number }>, box: DOMRect): WrittenLine[] {
  const lines: WrittenLine[] = [];
  let top = -Infinity;
  for (const { rect, at } of seen) {
    const last = lines[lines.length - 1];
    if (!last || rect.top > top + rect.height / 2) {
      top = rect.top;
      lines.push({ firstRight: rect.right - box.left, bottom: rect.bottom - box.top, lastAt: at });
    } else lines[lines.length - 1] = { ...last, bottom: Math.max(last.bottom, rect.bottom - box.top), lastAt: at };
  }
  return lines;
}

/** The bubble's shape grows with its words (a clip: its room in the chat never changes). */
function grow(bubble: HTMLElement, lines: readonly WrittenLine[], totalMs: number): Animation | undefined {
  const box = bubble.getBoundingClientRect();
  const css = getComputedStyle(bubble);
  const round = css.borderRadius && css.borderRadius !== '0px' ? ` round ${css.borderRadius}` : '';
  const steps = bubbleGrowth(box, { right: parseFloat(css.paddingRight) || 0, bottom: parseFloat(css.paddingBottom) || 0 }, lines, totalMs);
  return bubble.animate?.(
    steps.map((st) => ({ offset: st.offset, clipPath: `inset(0px ${st.right}px ${st.bottom}px 0px${round})` })),
    { duration: totalMs, easing: 'linear' },
  );
}

function writeIn(row: HTMLElement): void {
  const bubble = row.querySelector<HTMLElement>('[data-bubble]');
  const many = (bubble?.textContent?.length ?? 0) > MAX_CHARS;
  if (reducedMotion() || !bubble || many) {
    row.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: many ? 220 : 140, easing: 'ease-out' });
    return;
  }
  const { copy, words } = copyOf(bubble);
  copy.style.setProperty('--word-ms', `${WORD_MS}ms`);
  row.classList.add(WRITING);
  bubble.appendChild(copy);
  let over = false;
  let growth: Animation | undefined;
  const finish = (): void => {
    if (over) return;
    over = true;
    growth?.cancel();
    copy.remove();
    row.classList.remove(WRITING, GO);
  };
  // Two frames later the list has placed the row and scrolled to it (see flight.ts's land): then
  // only the words you can see write in, from the first of them (a long prompt shows its end).
  requestAnimationFrame(() => requestAnimationFrame(() => {
    if (over) return;
    const area = (row.closest<HTMLElement>('[data-flight-layer]') ?? document.documentElement).getBoundingClientRect();
    const rects = words.map((word) => ({ word, rect: word.getBoundingClientRect() }));
    const inView = rects.filter(({ rect }) => rect.bottom > area.top && rect.top < area.bottom);
    for (const { word } of rects) if (!inView.some((v) => v.word === word)) word.classList.add(STILL);
    const step = stepMs(inView.length);
    const seen = inView.map(({ word, rect }, i) => ({ word, rect, at: Math.round(i * step) }));
    for (const { word, at } of seen) word.style.setProperty('--delay', `${at}ms`);
    if (seen.length > BLUR_MAX_WORDS) copy.classList.add(PLAIN);
    const total = writeInMs(seen.length);
    growth = grow(bubble, linesOf(seen, bubble.getBoundingClientRect()), total);
    row.classList.add(GO);
    copy.classList.add(GO);
    setTimeout(finish, writeInMs(seen.length) + 60);
  }));
  // A hidden window draws no frames: the words must never stay hidden.
  setTimeout(finish, MAX_MS + 1000);
}

/**
 * For your own message's row: write it in when it just came and no flight claimed it. Call it
 * after useFlightLanding, so a flight that landed has marked the row first.
 */
export function useWriteIn(ref: React.RefObject<HTMLElement | null>, id: string, ts: number, enabled: boolean): void {
  useLayoutEffect(() => {
    const row = ref.current;
    if (!enabled || !row) return;
    if (!shouldWriteIn({ id, ts, now: Date.now(), claimed: flownIn(row), seen: written })) return;
    written.add(id);
    writeIn(row);
    // Only when the row first appears.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}
