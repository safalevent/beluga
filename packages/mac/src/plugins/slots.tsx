import { type ComponentType, type ReactNode, createContext, createElement, useContext, useSyncExternalStore } from 'react';
import type { SocketClient } from '@beluga/ipc/socket-client.js';
import { useBeluga } from '../lib/beluga.js';
import { PartBoundary } from '../lib/part-boundary.js';

/**
 * Where mods draw in the window (docs/plugins.md, "Mods"): named slots they add to, and parts they
 * replace. Each piece has its own boundary: one that throws shows nothing (a slot) or Beluga's own
 * part (a replacement), and its error goes to the plugin's problems.
 */

export const SLOTS = ['sidebar.top', 'sidebar.bottom', 'toolbar.end', 'composer.top', 'window'] as const;
export type SlotName = (typeof SLOTS)[number];
/** What can be replaced: a page by its view's kind, or the sidebar of one of Beluga's places. */
export type PartName = `page:${string}` | `place:${string}`;

export type ReplacementProps = Readonly<Record<string, unknown>> & { readonly original: ComponentType };

interface Piece {
  readonly key: number;
  readonly plugin: string;
  readonly at: SlotName | PartName;
  readonly component: ComponentType<never>;
}

let pieces: readonly Piece[] = [];
let nextKey = 1;
const listeners = new Set<() => void>();
const subscribe = (l: () => void): (() => void) => (listeners.add(l), () => void listeners.delete(l));
const set = (next: readonly Piece[]): void => {
  pieces = next;
  for (const l of [...listeners]) l();
};

/** Put a piece in a slot, or over a part → takes it out again. */
export function addPiece(plugin: string, at: SlotName | PartName, component: ComponentType<never>): () => void {
  const piece: Piece = { key: nextKey++, plugin, at, component };
  set([...pieces, piece]);
  return () => set(pieces.filter((p) => p !== piece));
}

const usePieces = (): readonly Piece[] => useSyncExternalStore(subscribe, () => pieces);

function Guard({ piece, instead, children }: { piece: Piece; instead?: ReactNode; children: ReactNode }) {
  const { home } = useBeluga();
  return (
    <PartBoundary part={`plugin:${piece.plugin}`} onCrash={(crash) => note(home, piece, crash)} fallback={() => instead ?? null}>
      {children}
    </PartBoundary>
  );
}
const note = (home: SocketClient, piece: Piece, crash: { readonly message?: string }): void => void home.api.plugins.note(piece.plugin, `mod, ${piece.at}`, crash.message ?? 'It threw while drawing').catch(() => undefined);

export function Slot({ name }: { name: SlotName }) {
  const here = usePieces().filter((p) => p.at === name);
  return (
    <>
      {here.map((p) => (
        <Guard key={p.key} piece={p}>
          {createElement(p.component)}
        </Guard>
      ))}
    </>
  );
}

const OriginalPart = createContext<ReactNode>(null);
/** One component for good, so Beluga's part keeps its state while the mod around it draws again. */
const Original = (): ReactNode => useContext(OriginalPart);

/** Beluga's own part, or what the latest mod put over it (which gets the part to draw as `original`). */
export function Part({ name, props, children }: { name: PartName; props?: Readonly<Record<string, unknown>>; children: ReactNode }) {
  const piece = usePieces().findLast((p) => p.at === name);
  if (!piece) return <>{children}</>;
  return (
    <Guard key={piece.key} piece={piece} instead={children}>
      <OriginalPart.Provider value={children}>{createElement(piece.component as ComponentType<ReplacementProps>, { ...props, original: Original })}</OriginalPart.Provider>
    </Guard>
  );
}
