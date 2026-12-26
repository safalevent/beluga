/**
 * The characters' coats (docs/sentinel-bots.md): matte and muted, each with an outline and markings
 * of its own hue. A dark page has its own set: pale coats a little deeper so they don't glare, dark
 * coats lifted, with a lighter outline, so they don't sink into the page.
 */
export const CREATURE_TINTS = ['sage', 'lilac', 'coal', 'steel', 'sand', 'lagoon', 'rose', 'plum', 'butter', 'mist', 'moss', 'clay', 'ivory', 'navy'] as const;
export type CreatureTint = (typeof CREATURE_TINTS)[number];

export interface Coat {
  readonly body: string;
  readonly line: string;
  /** Spots, stripes, pleats. */
  readonly mark: string;
  readonly belly: string;
  /** Eyes: a very deep shade of the coat, never black. */
  readonly ink: string;
}
type Pair = readonly [light: Coat, dark: Coat];
const coat = (body: string, line: string, mark: string, belly: string, ink: string): Coat => ({ body, line, mark, belly, ink });

const COATS: Readonly<Record<CreatureTint, Pair>> = {
  sage: [coat('#b6d6cb', '#7d9f97', '#98bfb2', '#e4eee1', '#384d57'), coat('#a3c6ba', '#5f857b', '#86ac9f', '#dfe9dc', '#22343c')],
  lilac: [coat('#bebcc8', '#868395', '#a3a0b2', '#eae4de', '#454355'), coat('#adaabb', '#706d83', '#918ea4', '#e6e0da', '#2b2938')],
  coal: [coat('#4f5862', '#343d45', '#3f4851', '#f5f2e8', '#23292e'), coat('#5d6874', '#93a0ac', '#4a545f', '#f0ede3', '#1a1f24')],
  steel: [coat('#7a95a4', '#526b79', '#647f8f', '#d3e0e1', '#334351'), coat('#7391a1', '#a0b9c5', '#5c7888', '#d5e1e2', '#1d2a34')],
  sand: [coat('#eecfa9', '#c39f7b', '#dcb78d', '#f8e8d2', '#484551'), coat('#dfbc92', '#a37f5b', '#c79f73', '#f2dfc6', '#332d33')],
  lagoon: [coat('#b2d2d2', '#7c9fa3', '#93b9bb', '#e2ede5', '#374c58'), coat('#9cc1c2', '#5d8488', '#7ea6a8', '#dde9e1', '#22343d')],
  rose: [coat('#e6bdb8', '#b88882', '#d3a29c', '#f8e9e3', '#54424a'), coat('#d8a8a2', '#99675f', '#c08c85', '#f3e1da', '#382a30')],
  plum: [coat('#8d7f95', '#645869', '#76687e', '#ddd2da', '#332b38'), coat('#8f8099', '#bcaec4', '#766881', '#dcd0da', '#221c27')],
  butter: [coat('#f0dfa8', '#c0a566', '#dcc684', '#fbf4dd', '#4d4640'), coat('#dfca8a', '#9c8246', '#c5ab66', '#f6edd0', '#363027')],
  mist: [coat('#cfd8dc', '#94a2aa', '#b2bfc6', '#f3f5f3', '#3f4c57'), coat('#bcc8ce', '#7b8b95', '#9dacb5', '#eef1ef', '#2a353e')],
  moss: [coat('#c3cda9', '#8f9b74', '#a9b58c', '#eef1df', '#464d40'), coat('#b0bc93', '#727f56', '#939f74', '#e9eed8', '#2f3529')],
  clay: [coat('#d9ab91', '#aa7b62', '#c4927a', '#f5e3d6', '#4f3f3f'), coat('#cb997d', '#8d5f47', '#b37f65', '#f0dccd', '#352829')],
  ivory: [coat('#f3efe4', '#b3ac9d', '#d9d3c4', '#ffffff', '#464a50'), coat('#e6e1d4', '#9d968a', '#c9c2b3', '#f7f4ec', '#2f3338')],
  navy: [coat('#667a9c', '#445574', '#536788', '#d9e1ea', '#2a3548'), coat('#6e84a9', '#9db0d0', '#586d92', '#d9e1ea', '#1a2334')],
};
export const coatOf = (tint: CreatureTint, dark: boolean): Coat => COATS[tint][dark ? 1 : 0];
