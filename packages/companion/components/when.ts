/** "7:00", or "Tue 7:00" when it isn't today. */
export function nextText(at: number | undefined, now = Date.now()): string | undefined {
  if (!at) return undefined;
  const d = new Date(at);
  const time = `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
  return new Date(now).toDateString() === d.toDateString() ? time : `${d.toLocaleDateString([], { weekday: 'short' })} ${time}`;
}
