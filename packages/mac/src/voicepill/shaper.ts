import type { SocketClient } from '@beluga/ipc/socket-client.js';
import { connectMachine } from '../lib/boot.js';
import type { VoiceAction } from './voice-actions.js';

/** A shortcut's own prompt, run on the computer it's set to (src/agent/voice-shape.ts): opened as you begin to speak, given your words when you stop. */
export interface Shaper {
  readonly shape: (words: string) => Promise<string>;
  readonly cancel: () => void;
}

const computers = new Map<string, Promise<SocketClient>>();
function computer(id: string): Promise<SocketClient> {
  const had = computers.get(id);
  if (had) return had;
  const link = connectMachine(id, {});
  computers.set(id, link);
  const gone = (): void => {
    if (computers.get(id) === link) computers.delete(id);
  };
  link.then((c) => c.onClose(gone), gone);
  return link;
}

export function openShaper(a: VoiceAction, here: () => Promise<SocketClient>): Shaper {
  const link = a.machine ? computer(a.machine) : here();
  const open = link.then(async (c) => ({ c, id: ((await c.api.voice.shapeWarm({ prompt: a.prompt.trim(), runtime: a.agent.runtime, ...(a.agent.model ? { model: a.agent.model } : {}) })) as { id: string }).id }));
  // Said when its answer is wanted, not before.
  open.catch(() => undefined);
  return {
    shape: async (words) => {
      const { c, id } = await open;
      return ((await c.api.voice.shape(id, words)) as { text: string }).text;
    },
    cancel: () => void open.then(({ c, id }) => c.api.voice.shapeCancel(id)).catch(() => undefined),
  };
}
