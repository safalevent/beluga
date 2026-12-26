import { type ReactNode, createContext, useContext } from 'react';

/**
 * Who your agent speaks as in a conversation, when it isn't itself: a sentinel in its own chat
 * (sentinel/bot/BotPage.tsx). Its face and name stand where the agent's would.
 */
export interface Speaker {
  readonly name: string;
  readonly face: ReactNode;
}
export const SpeakerContext = createContext<Speaker | undefined>(undefined);
export const useSpeaker = (): Speaker | undefined => useContext(SpeakerContext);
