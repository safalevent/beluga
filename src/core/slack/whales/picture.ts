import { Resvg } from '@resvg/resvg-js';
import { type Look, type Picture, coatOf, draw, lookOf } from '../../../shared/creature.js';

/**
 * A whale's picture for Slack: its face in a little water of its own colour, as Beluga shows it beside
 * a message, drawn from the same shapes (shared/creature). Slack rounds the corners itself.
 */
export const PICTURE_PX = 1024;

/** One of its colours with white or its line mixed in: `amount` of `b`. */
function mix(a: string, b: string, amount: number): string {
  const part = (hex: string, i: number): number => parseInt(hex.slice(i, i + 2), 16);
  return `#${[1, 3, 5].map((i) => Math.round(part(a, i) * (1 - amount) + part(b, i) * amount).toString(16).padStart(2, '0')).join('')}`;
}

const layers = (p: Picture): string =>
  p.layers
    .map((l) => {
      const paths = l.strokes
        .map((x) => `<path d="${x.d}" fill="${x.fill ?? 'none'}"${x.stroke ? ` stroke="${x.stroke}" stroke-width="${x.width}" stroke-linecap="round" stroke-linejoin="round"` : ''}${x.opacity ? ` opacity="${x.opacity}"` : ''}/>`)
        .join('');
      return `<g${l.cut ? ' clip-path="url(#body)"' : ''}${l.place ? ` transform="${l.place}"` : ''}>${paths}</g>`;
    })
    .join('');

export function whaleSvg(look: Look): string {
  const known = lookOf(look);
  const p = draw(known, 'idle', false);
  const coat = coatOf(known.tint, false);
  const [x, y, w, h] = p.face.split(' ').map(Number) as [number, number, number, number];
  // A little more room than beside a message: Slack cuts the corners round.
  const pad = w * 0.09;
  const box = { x: x - pad, y: y - pad, w: w + pad * 2, h: h + pad * 2 };
  // Its colour, thinned until any coat stands out on it.
  const sky = mix(coat.body, '#ffffff', 0.72);
  const swell = (top: number, fill: string): string => {
    const at = box.y + box.h * top;
    const q = box.w / 4;
    return `<path d="M${box.x} ${at}q${q / 2} -5 ${q} 0t${q} 0 ${q} 0 ${q} 0V${box.y + box.h}H${box.x}Z" fill="${fill}"/>`;
  };
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${PICTURE_PX}" height="${PICTURE_PX}" viewBox="${box.x} ${box.y} ${box.w} ${box.h}"><defs><clipPath id="body"><path d="${p.outline}"/></clipPath></defs><rect x="${box.x}" y="${box.y}" width="${box.w}" height="${box.h}" fill="${sky}"/>${swell(0.7, mix(coat.body, '#ffffff', 0.52))}<g transform="${p.pose}">${layers(p)}</g>${swell(0.86, mix(coat.body, '#ffffff', 0.3))}</svg>`;
}

export const whalePng = (look: Look): Uint8Array => new Uint8Array(new Resvg(whaleSvg(look), { fitTo: { mode: 'width', value: PICTURE_PX }, font: { loadSystemFonts: false } }).render().asPng());
