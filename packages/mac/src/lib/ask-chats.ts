import { useActions } from './actions.js';
import { setPanelTab } from './panel.js';
import { setPrefs } from './prefs.js';
import { toast, useApi, useBeluga } from './beluga.js';

/**
 * Ask about past work (BLG-63): a question becomes a new Ask chat of Your Mac, read-only, whose agent
 * answers from your chats with their chips. It opens at once. The sidebar search's last row and the
 * Find overlay (Tab) both start it with this.
 */
export function useAskChats(): (question: string) => void {
  const api = useApi();
  const actions = useActions();
  const { client } = useBeluga();
  return (question) => {
    const q = question.trim();
    if (!q) return;
    api.assistant
      .ask(q)
      .then((chat) => {
        const view = { kind: 'assistant', chat } as const;
        actions.run({ type: 'view', view });
        // Its Sources show beside the answer as it comes (BLG-64).
        setPrefs({ inspector: true });
        setPanelTab(view, 'sources');
      })
      .catch((err: unknown) => toast(client, err instanceof Error ? err.message : String(err), 'error'));
  };
}
