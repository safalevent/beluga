import { describe, expect, it } from 'vitest';

/** Through a variable: the root typecheck can't follow the Mac app's @beluga paths (its own tsc checks the file). */
const MODULE = '../packages/mac/src/chat/key-paste-model.js';
type Target = { readonly kind: string; readonly projectId?: string; readonly chat?: boolean };
type Model = {
  targetOf: (channel: string, view: { readonly newChatProject?: { readonly id: string } }) => Target;
};
const model = (): Promise<Model> => import(MODULE) as Promise<Model>;

// Where the key card keeps a pasted key (BLG-965).
describe('the key card’s place', () => {
  it('a new chat, in a project or in Chats: held for that chat, never the project’s (BLG-1737)', async () => {
    const { targetOf } = await model();
    expect(targetOf('draft', { newChatProject: { id: 'p1' } })).toEqual({ kind: 'draft', projectId: 'p1', chat: true });
    expect(targetOf('draft', { newChatProject: { id: 'chats' } })).toEqual({ kind: 'draft', projectId: 'chats', chat: true });
  });
});
