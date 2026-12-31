import { useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { ActionsDropdown } from '../components/SpecMenu.js';
import { useApp } from '../lib/beluga.js';
import { ChatAt, type SpotRect } from './PluginChat.js';
import { ItemSchema, defined, iconOf } from './toolbar.js';
import s from './plugins.module.css';

/**
 * Beluga's own parts over a plugin's page: its chat and its menu. The page only says where they go
 * and what is in them; they are drawn here, in the window, so nothing in them reaches the page but
 * what a person picked.
 */

const px = z.number().finite().min(-20_000).max(20_000);
export const RectSchema = z.object({ x: px, y: px, width: px, height: px });
const ChatSchema = z.object({
  shown: z.boolean(),
  rect: RectSchema.optional(),
  under: z.boolean().default(false),
  chat: z.string().min(1).max(200).nullish(),
  project: z.string().min(1).max(200).nullish(),
  note: z.object({ title: z.string().trim().min(1).max(80), text: z.string().max(8000) }).nullish(),
  refs: z.array(z.string().regex(/^[A-Z][A-Z0-9]{0,11}-\d{1,6}$/)).max(5000).nullish(),
});
export type ChatSpot = z.infer<typeof ChatSchema> & { readonly key: string; readonly write?: { readonly n: number; readonly text: string } };

export interface OpenMenu {
  readonly items: ReadonlyArray<z.infer<typeof ItemSchema>>;
  readonly at: { readonly x: number; readonly y: number };
  readonly done: (id: string | undefined) => void;
}

/** Room for a message and the box: a chat cut smaller would hide what a question is about. */
const MIN_W = 260;
const MIN_H = 220;
/** How many chats one page shows at once. */
export const MAX_CHATS = 4;

const problem = (what: string, error: z.ZodError): Error => new Error(`${what}: ${error.issues.slice(0, 3).map((i) => `${i.path.join('.')} ${i.message}`).join(', ')}`);

export function readChat(raw: unknown): z.infer<typeof ChatSchema> {
  const r = ChatSchema.safeParse(raw);
  if (!r.success) throw problem('chat', r.error);
  return r.data;
}

export function readMenu(items: unknown, at: unknown): Omit<OpenMenu, 'done'> {
  const r = z.object({ items: z.array(ItemSchema).min(1).max(60), at: z.object({ x: px, y: px }) }).safeParse({ items, at });
  if (!r.success) throw problem('menu', r.error);
  return r.data;
}

const QuestionSchema = z.object({ title: z.string().trim().min(1).max(120), message: z.string().max(1200).default(''), confirm: z.string().trim().min(1).max(40).default('OK'), destructive: z.boolean().optional() });
export function readQuestion(raw: unknown): z.infer<typeof QuestionSchema> {
  const r = QuestionSchema.safeParse(raw);
  if (!r.success) throw problem('confirm', r.error);
  return r.data;
}

interface PagePartsProps {
  readonly chats: readonly ChatSpot[];
  readonly menu: OpenMenu | undefined;
  /** The page's own project, for a new chat that names none. */
  readonly projectId?: string | undefined;
  readonly tell: (key: string, event: 'start' | 'ref', data: string) => void;
  /** What was to be put in its box is there. */
  readonly written: (key: string) => void;
}

export function PageParts({ chats, menu, projectId, tell, written }: PagePartsProps) {
  return (
    <>
      {chats.map((c) => (c.rect ? <Spot key={c.key} spot={c} rect={c.rect} projectId={projectId} tell={tell} written={written} /> : null))}
      {menu ? <MenuAt key={`${menu.at.x},${menu.at.y}`} menu={menu} /> : null}
    </>
  );
}

/** How long a chat takes no click after it came or moved, or after something in it began to ask: nothing gets a click that was meant for what was there before. */
const SETTLE_MS = 350;

function Spot({ spot, rect, projectId, tell, written }: { spot: ChatSpot; rect: SpotRect; projectId: string | undefined } & Pick<PagePartsProps, 'tell' | 'written'>) {
  const asks = useApp((st) => `${st.approvals.map((a) => a.id).join()} ${st.questions.map((q) => q.qid).join()}`);
  // Out of sight or too small it stays, unseen: what you wrote in it is there when it is back.
  const away = !spot.shown || rect.width < MIN_W || rect.height < MIN_H;
  const [still, setStill] = useState(false);
  const { x, y, width, height } = rect;
  useEffect(() => {
    setStill(false);
    const timer = setTimeout(() => setStill(true), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [x, y, width, height, spot.under, away, asks]);
  const say = useRef(tell);
  say.current = tell;
  const [onRef] = useState(() => (code: string) => say.current(spot.key, 'ref', code));
  const [onStart] = useState(() => (chat: string) => say.current(spot.key, 'start', chat));
  return <ChatAt rect={rect} away={away} under={spot.under} still={still} chat={spot.chat ?? undefined} project={spot.project ?? projectId} note={spot.note ?? undefined} refs={spot.refs ?? undefined} write={spot.write} onRef={onRef} onStart={onStart} onWritten={() => written(spot.key)} />;
}

function MenuAt({ menu }: { menu: OpenMenu }) {
  const picked = useRef<string | undefined>(undefined);
  return (
    <ActionsDropdown
      align="start"
      open
      onOpenChange={(open) => (open ? undefined : menu.done(picked.current))}
      items={menu.items.map(({ id, icon, label, ...rest }) => ({ label, ...iconOf(icon), ...defined(rest), onSelect: () => void (picked.current = id) }))}
    >
      <span className={s.menuAt} style={{ left: menu.at.x, top: menu.at.y }} />
    </ActionsDropdown>
  );
}
