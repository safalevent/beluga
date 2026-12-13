import { isSmall } from '../../../../../src/shared/preview/ref.js';

/**
 * The window's `drawPreview` capability (BLG-1269): a preview your agent is about to show, drawn
 * off screen so it can check it first (src/preview/check.ts). The frame is the chat's own (the same
 * page, sandbox and messages, preview/runtime.ts), placed where nobody sees it and taken away after.
 * It answers whether it drew, how tall, why not, and its picture. Plain DOM, browser-safe.
 */

export interface DrawnFrame {
  readonly drawn: boolean;
  readonly height?: number;
  readonly png?: string;
  readonly error?: { readonly message: string; readonly stack?: string };
  readonly events?: readonly string[];
  readonly timedOut?: boolean;
  /** How many things in it you can use (buttons, fields, tabs…): none, and a picture says it all. */
  readonly controls?: number;
  /** The picture's density (2: taken at twice its size). */
  readonly scale?: number;
}

/** How long a drawing may take (a first build of a big app's CSS included). */
const DRAW_MS = 15_000;
/** After it drew, how long to wait for a failure or a late height (an effect that throws). */
const SETTLE_MS = 700;
/** How long its picture may take. */
const SHOT_MS = 6_000;
/** The width it's drawn at (a chat column); a page asks for a desktop's. */
const WIDTH = 760;

/** Only a preview of this computer's own preview server (http://127.0.0.1:port/p/<id>/). */
export function previewAddress(url: unknown): string | undefined {
  if (typeof url !== 'string') return undefined;
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' || (u.hostname !== '127.0.0.1' && u.hostname !== 'localhost') || !/^\/p\/[0-9a-f]{32}\/$/.test(u.pathname)) return undefined;
    return u.toString();
  } catch {
    return undefined;
  }
}

/** Draw one preview off screen and say how it went. */
export function drawPreview(frame: unknown): Promise<DrawnFrame> {
  const req = (frame ?? {}) as { url?: unknown; props?: unknown; width?: unknown };
  const url = previewAddress(req.url);
  if (!url) return Promise.reject(new Error('Not a preview of this computer'));
  const props = req.props && typeof req.props === 'object' ? req.props : {};
  const width = typeof req.width === 'number' && req.width >= 320 && req.width <= 1600 ? Math.round(req.width) : WIDTH;
  return new Promise<DrawnFrame>((resolve) => {
    const iframe = document.createElement('iframe');
    iframe.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms');
    iframe.setAttribute('referrerpolicy', 'no-referrer');
    iframe.setAttribute('aria-hidden', 'true');
    iframe.tabIndex = -1;
    // Drawn, but where nobody sees it: inside the window (a frame far off screen or hidden outright is
    // throttled, and never measures itself), fully clipped and behind everything.
    iframe.style.cssText = `position:fixed;left:0;top:0;width:${width}px;height:600px;border:0;clip-path:inset(0 100% 100% 0);z-index:-1;pointer-events:none;`;
    const events: string[] = [];
    let height: number | undefined;
    let controls: number | undefined;
    let cropped = false;
    let drawn = false;
    let settled: ReturnType<typeof setTimeout> | undefined;
    let shot: ReturnType<typeof setTimeout> | undefined;
    let finished = false;
    const finish = (out: DrawnFrame): void => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      clearTimeout(settled);
      clearTimeout(shot);
      window.removeEventListener('message', onMessage);
      iframe.remove();
      // Pictures are taken at this screen's density (twice on a Retina screen, at most; preview/tools.ts).
      const scale = Math.min(2, window.devicePixelRatio || 1) || 1;
      resolve({ ...out, scale, ...(height !== undefined ? { height } : {}), ...(controls !== undefined ? { controls } : {}), ...(events.length ? { events } : {}) });
    };
    const post = (msg: Record<string, unknown>): void => iframe.contentWindow?.postMessage(msg, '*');
    const picture = (): void => {
      post({ beluga: 'snapshot' });
      shot = setTimeout(() => finish({ drawn: true }), SHOT_MS);
    };
    const onMessage = (e: MessageEvent): void => {
      if (e.source !== iframe.contentWindow || !e.data || typeof e.data !== 'object') return;
      const msg = e.data as { beluga?: string; height?: number; controls?: number; message?: string; stack?: string; name?: string; detail?: string; png?: string };
      switch (msg.beluga) {
        case 'ready':
          post({ beluga: 'props', props });
          post({ beluga: 'canvas', dark: false });
          break;
        case 'size':
          if (typeof msg.controls === 'number') controls = msg.controls;
          // A small part is pictured at its own size: the frame narrows to it (with the stage's
          // padding), so the picture is the part, not a wide canvas with the part in it.
          if (!cropped && isSmall((msg as { width?: number }).width, msg.height, width)) {
            cropped = true;
            iframe.style.width = `${Math.ceil((msg as { width: number }).width) + 40}px`;
          }
          if (typeof msg.height === 'number') {
            height = msg.height;
            // The frame grows with it, so what's below the first screen is in the picture too.
            iframe.style.height = `${Math.max(120, Math.min(4000, msg.height))}px`;
          }
          break;
        case 'event':
          events.push(`${msg.name ?? 'callback'}${msg.detail ? ` (${msg.detail})` : ''}`);
          break;
        case 'error':
          finish({ drawn: false, error: { message: String(msg.message ?? ''), ...(msg.stack ? { stack: String(msg.stack) } : {}) } });
          break;
        case 'stale':
          finish({ drawn: false, error: { message: 'The file changed and doesn’t build now' } });
          break;
        case 'drawn':
          if (drawn) break;
          drawn = true;
          settled = setTimeout(picture, SETTLE_MS);
          break;
        case 'snapshot':
          finish({ drawn: true, ...(typeof msg.png === 'string' ? { png: msg.png } : {}) });
          break;
      }
    };
    const timer = setTimeout(() => finish(drawn ? { drawn: true } : { drawn: false, timedOut: true }), DRAW_MS);
    window.addEventListener('message', onMessage);
    iframe.src = url;
    document.body.appendChild(iframe);
  });
}
