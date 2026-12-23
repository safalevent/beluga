/**
 * Make a text box as tall as its words, up to `max`. It has to be made small for a moment to be
 * measured; its parent keeps its height meanwhile. Without that, the chat above grew into the room
 * for that moment and the browser moved its scroll position up by as much as the box is tall, on
 * every key: a chat at the bottom jumped away from it, more the longer the text.
 */
export function fitHeight(el: HTMLTextAreaElement, max: number): void {
  const holder = el.parentElement;
  const before = holder?.style.minHeight ?? '';
  if (holder) holder.style.minHeight = `${holder.getBoundingClientRect().height}px`;
  el.style.height = '0px';
  el.style.height = `${Math.min(el.scrollHeight, max)}px`;
  if (holder) holder.style.minHeight = before;
}
