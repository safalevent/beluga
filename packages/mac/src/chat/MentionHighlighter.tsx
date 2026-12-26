import { Fragment, type RefObject, useEffect, useMemo, useRef } from "react";
import { splitWorktreeRefs } from "@beluga/shared/worktree-refs.js";
import { useApp, useBeluga } from "../lib/beluga.js";
import { type ChatRefOf, boxedChats, chatRefOf, plainChats } from "./chat-box.js";
import { ImageChip } from "./ImageChip.js";
import { Icon, type IconName } from "../components/Icon.js";
import { PlaceIcon } from "../machines/PlaceIcon.js";
import { IMAGE_REF, refOf } from "./image-refs.js";
import {
  type MentionKind,
  type MentionPiece,
  type MentionRef,
  type MentionWorld,
  markTime,
  mentionGoesOn,
  splitMentions,
} from "./mentions.js";
import m from "./mention.module.css";
import type { ChipSpan } from "./chip-caret.js";
import { useChipCaret } from "./use-chip-caret.js";
import { splitKeyRefs } from "./key-refs.js";
import { useKeyChipFit } from "./key-chip-fit.js";
import { leadingCommand } from "./command-chip.js";
import k from "./key-paste.module.css";
import { boxedWorktrees, plainWorktrees, type WorktreeNames, worktreeNamesOf } from "./worktree-box.js";

function withImages(piece: MentionPiece): MentionPiece[] {
  if ("ref" in piece) return [piece];
  const out: MentionPiece[] = [];
  let last = 0;
  for (const m of piece.text.matchAll(IMAGE_REF)) {
    const at = m.index ?? 0;
    if (at > last) out.push({ text: piece.text.slice(last, at) });
    // "[2 …142525-fpxw]": the pasted image it points at, a chip with the end of its name.
    const { n, name } = refOf(m);
    out.push({ raw: m[0], ref: { kind: "image", label: name ?? `image ${n}` } });
    last = at + m[0].length;
  }
  if (last < piece.text.length) out.push({ text: piece.text.slice(last) });
  return out;
}

/**
 * A pasted worktree link to one of yours (BLG-878): a chip with its name, as an image's. Written
 * short in the box ("[\u2007name]", worktree-box.ts), or bare ("worktree:wt-…") from before.
 */
function withWorktrees(piece: MentionPiece, names: WorktreeNames): MentionPiece[] {
  if ("ref" in piece || !names.size) return [piece];
  const out: MentionPiece[] = [];
  let last = 0;
  for (const w of boxedWorktrees(piece.text, names)) {
    if (w.start > last) out.push({ text: piece.text.slice(last, w.start) });
    out.push({ raw: piece.text.slice(w.start, w.end), ref: { kind: "worktree", label: names.get(w.id)!, id: w.id } });
    last = w.end;
  }
  if (last < piece.text.length) out.push({ text: piece.text.slice(last) });
  return out.flatMap((p): MentionPiece[] =>
    "ref" in p
      ? [p]
      : splitWorktreeRefs(p.text, (id) => names.has(id)).map((q) =>
          "id" in q ? { raw: q.raw, ref: { kind: "worktree" as const, label: names.get(q.id)!, id: q.id } } : q,
        ),
  );
}

/** A `$NAME` this chat keeps (a key kept out of the chat, BLG-965): a key chip over its words. */
function withKeys(piece: MentionPiece, names: ReadonlySet<string>): MentionPiece[] {
  if ("ref" in piece || !names.size) return [piece];
  return splitKeyRefs(piece.text, names).map((p) => ("name" in p ? { raw: p.raw, ref: { kind: "key" as const, label: p.name } } : p));
}

/** A chat's mention written short in the box ("[@\u2007Title]", chat-box.ts): a chip with its title. */
function withChats(piece: MentionPiece, refOf: ChatRefOf | undefined): MentionPiece[] {
  if ("ref" in piece || !refOf) return [piece];
  const out: MentionPiece[] = [];
  let last = 0;
  for (const c of boxedChats(piece.text, refOf)) {
    if (c.start > last) out.push({ text: piece.text.slice(last, c.start) });
    out.push({ raw: piece.text.slice(c.start, c.end), ref: { kind: "chat", label: c.label.replace(/\u00a0/g, " "), id: c.ref } });
    last = c.end;
  }
  if (last < piece.text.length) out.push({ text: piece.text.slice(last) });
  return out;
}

/** A command or skill picked from the / list, at the start of the box: a chip over "/name " (BLG-1187). */
function withCommand(pieces: readonly MentionPiece[], names: ReadonlySet<string>): MentionPiece[] {
  const first = pieces[0];
  const hit = first && !("ref" in first) && names.size ? leadingCommand(first.text, names) : undefined;
  if (!first || !hit || "ref" in first) return [...pieces];
  const rest = first.text.slice(hit.raw.length);
  return [{ raw: hit.raw, ref: { kind: "command", label: hit.raw.trimEnd() } }, ...(rest ? [{ text: rest }] : []), ...pieces.slice(1)];
}

/** Each worktree's name by id, as one string (so the box draws again only when one changes). */
const namesOf = new WeakMap<object, string>();
function worktreeNames(projects: Parameters<typeof worktreeNamesOf>[0]): string {
  let names = namesOf.get(projects);
  if (names === undefined) namesOf.set(projects, (names = JSON.stringify([...worktreeNamesOf(projects)])));
  return names;
}

/**
 * A bare "worktree:wt-…" or a whole chat mention ("@Title (chat: …)", typed or from before) takes
 * more room than its name: its chip starts at the start of that room.
 */
const isBare = (p: MentionPiece): boolean => "ref" in p && (p.raw.startsWith("worktree:") || (p.ref.kind === "chat" && !p.raw.startsWith("[")));

/**
 * Copied or cut from the box, a worktree's short link goes on the clipboard whole ("worktree:wt-…"),
 * and a chat's short mention with its ref ("@Title (chat: …)").
 */
function useWholeLinksOnCopy(input: RefObject<HTMLTextAreaElement | null>, known: string): void {
  const { client } = useBeluga();
  useEffect(() => {
    const el = input.current;
    if (!el) return;
    const names = new Map(JSON.parse(known) as [string, string][]);
    const onCopy = (e: ClipboardEvent): void => {
      const picked = el.value.slice(el.selectionStart, el.selectionEnd);
      const whole = plainChats(plainWorktrees(picked, names), chatRefOf(client.store.getState()));
      if (whole === picked || !e.clipboardData) return;
      e.preventDefault();
      e.clipboardData.setData("text/plain", whole);
      if (e.type === "cut") document.execCommand("delete");
    };
    el.addEventListener("copy", onCopy);
    el.addEventListener("cut", onCopy);
    return () => {
      el.removeEventListener("copy", onCopy);
      el.removeEventListener("cut", onCopy);
    };
  }, [input, known, client]);
}

/** Drawn as a chip over the room its words take (the box's own words go see-through). */
const isChip = (p: MentionPiece): boolean =>
  "ref" in p && (p.ref.kind === "image" || p.ref.kind === "worktree" || p.ref.kind === "chat" || p.ref.kind === "key" || p.ref.kind === "command" || isPicked(p));

type RefPiece = Extract<MentionPiece, { readonly ref: MentionRef }>;

/** What the @ list picks (a person, an agent, a project, a worktree, a folder, a file, a task, a place). */
const PICKED: ReadonlySet<MentionKind> = new Set(["friend", "claude", "project", "workspace", "folder", "file", "task", "place"]);
const isPicked = (p: MentionPiece): boolean => "ref" in p && PICKED.has(p.ref.kind);

/** Each picked kind's icon, the same as in the @ and / lists. */
const PICK_ICON: Partial<Record<MentionKind, IconName>> = { friend: "person", claude: "claude", project: "grid", workspace: "branch", folder: "folder", file: "file", task: "task", command: "command" };

/**
 * The words a picked chip shows: its icon stands in for the "@" (or the "/"), so the name fits in
 * the room its words take. "@claude:mia" shows as "mia’s agent" next to the Claude mark.
 */
function pickName(p: RefPiece): string {
  const bare = p.raw.replace(/^[@/]/, "").trimEnd();
  if (p.ref.kind === "place") return bare.replace(/^(?:factory|computer):/i, "");
  return p.ref.kind === "claude" && /^claude:/i.test(bare) ? p.ref.label : bare;
}

/** Where each chip's words are in the text (the pieces, laid end to end, are the text). */
function chipSpans(pieces: readonly MentionPiece[], world: MentionWorld): { all: ChipSpan[]; whole: ChipSpan[] } {
  const all: ChipSpan[] = [];
  const whole: ChipSpan[] = [];
  let at = 0;
  for (const p of pieces) {
    const length = "ref" in p ? p.raw.length : p.text.length;
    if (isChip(p)) {
      const span: ChipSpan = { start: at, end: at + length, ...("ref" in p && isPicked(p) ? { goesOn: (typed) => mentionGoesOn(p, typed, world) } : {}) };
      all.push(span);
      if ("ref" in p && p.ref.kind !== "image") whole.push(span);
    }
    at += length;
  }
  return { all, whole };
}

/**
 * Behind the message box: the same text, invisible, with every mention that names someone or
 * something marked, so "@mia" or "@src/auth.ts" shows as a pill while you type. It follows the
 * box's scrolling; the box itself stays a plain text field (typing, selection, undo as usual).
 *
 * An image's reference is drawn as a chip (an icon and the end of its file name) over the room
 * its words take, and so is a pasted worktree link (its branch icon and name): while there is one, the words show from here and the box's own go see-through
 * (its caret and selection stay). So are the words that say when a schedule sends, in blue. The words under a chip are one piece: the caret steps over them
 * and Backspace takes them whole (use-chip-caret.ts).
 */
/** A box with no mentions to mark (only its images). */
const NO_KEYS: readonly string[] = [];
const NO_MENTIONS: MentionWorld = {
  friends: [],
  peers: [],
  projects: [],
  workspaces: [],
};

export function MentionHighlighter({
  text,
  world = NO_MENTIONS,
  input,
  className,
  keys = NO_KEYS,
  entering = NO_KEYS,
  commands = NO_KEYS,
  time,
}: {
  text: string;
  world?: MentionWorld;
  input: RefObject<HTMLTextAreaElement | null>;
  className: string;
  /** Variable names `$NAME` may mean here: drawn as key chips (BLG-965). */
  keys?: readonly string[];
  /** Keys just kept: their chips grow in, where the key's words were. */
  entering?: readonly string[];
  /** Commands and skills the / list offers here: one picked at the start shows as a chip (BLG-1187). */
  commands?: readonly string[];
  /** The time words at the start that are when a schedule sends (schedule-mode.tsx): a blue chip with a clock. */
  time?: { readonly start: number; readonly end: number; readonly pop?: number } | undefined;
}) {
  const layer = useRef<HTMLDivElement>(null);
  const { client } = useBeluga();
  const known = useApp((st) => (text.includes("worktree:") || text.includes("\u2007") ? worktreeNames(st.projects) : "[]"));
  // Chats' titles too: a short mention whose chat was renamed or removed is found again (or not).
  const chatTitles = useApp((st) => (text.includes("[@\u2007") ? st.projects : undefined));
  const { start, end } = time ?? {};
  const pieces = useMemo(() => {
    const names = new Map(JSON.parse(known) as [string, string][]);
    const refOf = chatTitles ? chatRefOf(client.store.getState()) : undefined;
    const keyNames = new Set(keys);
    const drawn = withCommand(splitMentions(text, world), new Set(commands))
      .flatMap((p) => withKeys(p, keyNames))
      .flatMap((p) => withChats(p, refOf))
      .flatMap(withImages)
      .flatMap((p) => withWorktrees(p, names));
    return start === undefined || end === undefined ? drawn : markTime(drawn, { start, end });
    // Its pop too: a chip grown in again is a new layout, for the chips to fit again.
  }, [text, world, known, chatTitles, client, keys, commands, start, end, time?.pop]);
  // A chip covers its words and a time is in its own colour: the words are drawn here, not by the box.
  const inked = pieces.some((p) => isChip(p) || ("ref" in p && p.ref.kind === "time"));
  const spans = useMemo(() => chipSpans(pieces, world), [pieces, world]);
  useChipCaret(input, text, spans.all, spans.whole);
  useKeyChipFit(layer, pieces);
  useWholeLinksOnCopy(input, known);
  useEffect(() => {
    const el = input.current;
    if (!el) return;
    el.classList.toggle(m.inkBehind!, inked);
    return () => el.classList.remove(m.inkBehind!);
  }, [input, inked]);
  useEffect(() => {
    const el = input.current;
    if (!el) return;
    const follow = (): void => {
      if (layer.current) layer.current.scrollTop = el.scrollTop;
    };
    follow();
    el.addEventListener("scroll", follow);
    return () => el.removeEventListener("scroll", follow);
  }, [input, text]);
  if (!pieces.some((p) => "ref" in p)) return null;
  return (
    <div
      ref={layer}
      className={`${className} ${m.highlighter}`}
      aria-hidden="true"
      data-testid="mention-highlighter"
      data-ink={inked || undefined}
    >
      {pieces.map((p, i) =>
        "ref" in p && p.ref.kind === "key" ? (
          <mark key={`k${i}:${p.ref.label}`} className={m.imageChip} data-mention={p.raw} data-kind="key">
            <span className={m.chipRoom}>{p.raw}</span>
            <span className={`${m.chipFace} ${k.keyChip}`} data-key-chip={p.ref.label} data-enter={entering.includes(p.ref.label) || undefined}>
              <Icon name="key" size={10} />
              <span className={k.keyChipName}>{p.ref.label}</span>
            </span>
          </mark>
        ) : "ref" in p && (p.ref.kind === "command" || isPicked(p)) ? (
          <Fragment key={`p${i}:${p.raw}`}>
          {/* A command's space after it stays out of its room: the chip ends before it. */}
          <mark className={m.imageChip} data-mention={p.raw.trimEnd()} data-kind={p.ref.kind}>
            <span className={m.chipRoom}>{p.raw.trimEnd()}</span>
            <span className={`${m.chipFace} ${m.pickChip}`} data-kind={p.ref.kind} data-mention-chip={p.raw} data-command-chip={p.ref.kind === "command" ? p.ref.label : undefined}>
              {p.ref.place ? <PlaceIcon place={p.ref.place} size={10} /> : <Icon name={p.ref.mark ?? PICK_ICON[p.ref.kind] ?? "spark"} size={10} />}
              <span className={m.pickChipName}>{pickName(p)}</span>
            </span>
          </mark>
          {p.raw.slice(p.raw.trimEnd().length)}
          </Fragment>
        ) : "ref" in p && isChip(p) ? (
          <mark key={i} className={m.imageChip} data-mention={p.raw} data-kind={p.ref.kind}>
            <span className={m.chipRoom}>{p.raw}</span>
            <ImageChip className={isBare(p) ? `${m.chipFace} ${m.chipHug}` : p.ref.kind === "image" ? m.chipFace : `${m.chipFace} ${m.chipSnug}`} label={p.ref.label} icon={p.ref.kind === "worktree" ? "branch" : p.ref.kind === "chat" ? "chat" : "image"} />
          </mark>
        ) : "ref" in p && p.ref.kind === "time" && time ? (
          // The time it sends at: a chip with a clock over the room its words take (the words stay editable under it).
          <mark key={`t${time.pop ?? 0}`} className={m.imageChip} data-kind="time" data-time="set" data-mention={p.raw}>
            <span className={m.chipRoom}>{p.raw}</span>
            <span className={`${m.chipFace} ${m.timeChip}`} data-time-chip={p.raw} data-enter={time.pop ? true : undefined}>
              <Icon name="clock" size={10} />
              <span className={m.timeChipName}>{p.raw}</span>
            </span>
          </mark>
        ) : "ref" in p ? (
          <mark
            key={i}
            className={m.mark}
            data-kind={p.ref.kind}
            data-mention={p.raw}
          >
            {p.raw}
          </mark>
        ) : (
          <span key={i}>{p.text}</span>
        ),
      )}
      {/* A last line that ends in a newline still takes its height. */}
      {"​"}
    </div>
  );
}
