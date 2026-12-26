import { type Tile, tileSentinelOf } from '@beluga/core/sentinel/dashboard-model.js';
import type { Sentinel, SentinelState } from '@beluga/core/sentinel/model.js';
import { ASSISTANT_TITLE } from '@beluga/shared/assistant.js';

/** Who fills a tile, and the project it works in (none: Your Mac). */
export interface TileSource {
  readonly sentinel: Sentinel;
  readonly id?: string;
  readonly name: string;
}

export function tileSource(state: SentinelState, tile: Tile, projects: ReadonlyArray<{ readonly id: string; readonly name: string }>): TileSource | undefined {
  const sid = tileSentinelOf(tile);
  const sentinel = sid ? state.items.find((i) => i.id === sid) : undefined;
  if (!sentinel) return undefined;
  const p = sentinel.projectId ? projects.find((x) => x.id === sentinel.projectId) : undefined;
  return { sentinel, ...(p ? { id: p.id, name: p.name } : { name: ASSISTANT_TITLE }) };
}
