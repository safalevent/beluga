import { keyPlatform } from './shortcuts-model.js';

/**
 * Pinch to zoom on Linux and Windows touchpads. On a Mac nothing here runs: its web view already
 * sends pinches the way every zoomable view reads them.
 *
 * Everything that zooms (the graphs, a picture, a PDF) reads a pinch as Ctrl+wheel. Elsewhere:
 *
 * - Windows: WebView2 sends that once it may pinch (`zoomHotkeysEnabled`, tauri.windows.conf.json).
 * - Linux: WebKitGTK keeps the pinch to itself and magnifies the whole window. The shell takes it
 *   first (src-tauri/src/pinch.rs) and tells the page, which makes the Ctrl+wheel here.
 * - Both: React Flow makes a pinch ten times stronger only where the browser says "Mac", so
 *   elsewhere a graph hardly moved. Its small steps are made as strong here; a mouse wheel's
 *   notches, big already, are left as they are.
 */

/** What React Flow multiplies a pinch by on a Mac, and nowhere else (@xyflow/system `wheelDelta`). */
const GRAPH_PINCH = 10;
/** A mouse wheel's notch is about 100 px (66 at 150% scaling); one event of a pinch is a few. */
const NOTCH_PX = 40;

/** What the shell says for one step of a pinch: a wheel's distance, and where the pointer is. */
export interface PinchPayload {
  readonly deltaY: number;
  readonly x: number;
  readonly y: number;
}

/** How far a Ctrl+wheel over a graph should count, so a pinch zooms it as it does on a Mac. */
export function graphPinchDelta(deltaY: number, deltaMode: number): number {
  return deltaMode === 0 && Math.abs(deltaY) < NOTCH_PX ? deltaY * GRAPH_PINCH : deltaY;
}

const wheelAt = (deltaY: number, at: { readonly clientX: number; readonly clientY: number }): WheelEvent =>
  new WheelEvent('wheel', { deltaY, clientX: at.clientX, clientY: at.clientY, ctrlKey: true, bubbles: true, cancelable: true, composed: true });

/** A pinch the shell saw (Linux), as the Ctrl+wheel the views read. */
function onShellPinch({ deltaY, x, y }: PinchPayload): void {
  document.elementFromPoint(x, y)?.dispatchEvent(wheelAt(deltaY, { clientX: x, clientY: y }));
}

/** Install once, at the start (main.tsx). `app`: in Beluga's own window, not a browser's tab. */
export function installTouchpadPinch(app: boolean): void {
  const platform = keyPlatform();
  if (platform === 'mac') return;
  const strengthened = new WeakSet<Event>();
  const onWheel = (e: WheelEvent): void => {
    if (!e.ctrlKey) return;
    // Beluga's window itself never zooms (a browser's tab still may).
    if (app) e.preventDefault();
    if (strengthened.has(e) || !(e.target instanceof Element) || !e.target.closest('.react-flow')) return;
    const deltaY = graphPinchDelta(e.deltaY, e.deltaMode);
    if (deltaY === e.deltaY) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const stronger = wheelAt(deltaY, e);
    strengthened.add(stronger);
    e.target.dispatchEvent(stronger);
  };
  window.addEventListener('wheel', onWheel, { capture: true, passive: false });
  if (app && platform === 'linux') {
    void import('@tauri-apps/api/event')
      .then(({ listen }) => listen<PinchPayload>('touchpad-pinch', (e) => onShellPinch(e.payload)))
      .catch((err: unknown) => console.error('touchpad pinch: could not listen to the shell', err));
  }
}
