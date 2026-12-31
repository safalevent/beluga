import { ArrowUp, Bot, Check, CircleAlert, Film, Hourglass, ImageIcon, MessageSquare } from 'lucide-react-native';
import { Fragment, type ReactNode, useContext, useMemo, useState } from 'react';
import { Image } from 'expo-image';
import { ActivityIndicator, Linking, type StyleProp, Text, type TextStyle, View } from 'react-native';
import { OutputsTopic, PlayMark, openOutput, sizeOf } from './Outputs';
import { Block } from './render/Block';
import { CodeChip } from './render/CodeChip';
import { InlineThing, useWorktreeIds } from './render/Inline';
import { copy } from './render/parts';
import { ViewCard } from './render/ViewCard';
import { TASK_LINK_SCHEME, codeChatRefs, codeWorktreeRefs, linkTaskKeys, readInline, splitInlineMath, tableView } from '../lib/render';
import { TaskChip, type TaskRef, useTaskIndex } from './render/TaskChip';
import { InlineMath, type MathMap } from './render/MathBlock';
import Animated, { FadeIn, FadeOut } from 'react-native-reanimated';
import { useFile, useComputerWords } from '../lib/hooks';
import type { ConvSummary, OutputView, ProseView, SubAgentView, Topic } from '../lib/link/protocol';
import { color, tint, type } from '../lib/theme';
import { Press, T, type Tone, toneInk } from './ui';

/** Pieces of a conversation: Claude's prose (code folded), the live step, sub-agents. */

/** A conversation's screen; `on`: one of your computers', opened over its own link (BLG-810). */
export const convHref = (topic: string, on?: string): string => `/conv/${encodeURIComponent(topic.replace(/^conv:/, ''))}${on ? `?on=${encodeURIComponent(on)}` : ''}`;
export const chatHref = (topic: string): string => `/chat/${encodeURIComponent(topic.replace(/^chat:/, ''))}`;

/** Base text style the inline pieces build on. */
type Base = { readonly fontSize: number; readonly color: string } & object;

/**
 * Words with their inline math (BLG-87): each `$…$` drawn as the Mac typeset it (or its TeX).
 * Prices ("$5 and $10") stay words (splitInlineMath).
 */
function withMath(s: string, base: Base, math: MathMap | undefined, key: () => number, bold = false): ReactNode[] {
  if (!s.includes('$')) return [s];
  return splitInlineMath(s).map((p) => ('tex' in p ? <InlineMath key={key()} tex={p.tex} {...(math ? { math } : {})} size={base.fontSize} ink={bold ? color.text : base.color} /> : p.text.replace(/\\\$/g, () => '$')));
}

/**
 * Inline: **bold**, `code` (an inline element when it reads as one: docs/views.md), [links](…),
 * and `$math$` in the words and bold around them (never inside code). `tasks`: the board's keys
 * (BLG-109); a bare "BLG-12" or "@BLG-12" it has is a task chip, as on the Mac (shared linkTaskKeys).
 * `files`: what the words show or name (1.95): a tap on one opens it.
 */
function inline(s: string, base: Base, math?: MathMap, tasks?: ReadonlyMap<string, TaskRef>, files?: ProseView['files']): ReactNode[] {
  const words = tasks?.size ? linkTaskKeys(s, (k) => tasks.has(k), { mentions: true }) : s;
  return pieces(words, base, math, tasks, false, files);
}

function pieces(s: string, base: Base, math: MathMap | undefined, tasks: ReadonlyMap<string, TaskRef> | undefined, bold: boolean, files: ProseView['files']): ReactNode[] {
  const out: ReactNode[] = [];
  const re = bold ? /(`[^`]+`|!?\[[^\]\n]+\]\([^)\s]+\))/g : /(\*\*[^*]+\*\*|`[^`]+`|!?\[[^\]\n]+\]\([^)\s]+\))/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  const key = () => i++;
  while ((m = re.exec(s))) {
    if (m.index > last) out.push(...withMath(s.slice(last, m.index), base, math, key, bold));
    const tok = m[0];
    // Bold: its words, and what's inside it (a task chip, code, a link) drawn as anywhere else.
    if (tok.startsWith('**')) out.push(<Text key={i++} style={[base, { fontWeight: '700', color: color.text }]}>{pieces(tok.slice(2, -2), base, math, tasks, true, files)}</Text>);
    else if (tok.startsWith('[') || tok.startsWith('![')) {
      // A picture inside a sentence reads as its words, like a link (no stray "!").
      const lm = /^!?\[([^\]]+)\]\(([^)\s]+)\)$/.exec(tok)!;
      const href = lm[2]!;
      // A task key (linkTaskKeys): its chip. A web link opens; anything else (a path on the Mac) reads as its words.
      if (href.startsWith(TASK_LINK_SCHEME)) {
        const k = href.slice(TASK_LINK_SCHEME.length);
        out.push(<TaskChip key={i++} k={k} task={tasks?.get(k)} />);
      } else if (files?.[href]) out.push(<FileWords key={i++} file={files[href]} style={[base, { color: color.info, fontWeight: '600' }]}>{lm[1]}</FileWords>);
      else
      out.push(
        /^https?:\/\//.test(href) ? (
          <Text key={i++} onPress={() => void Linking.openURL(href)} style={[base, { color: color.info, textDecorationLine: 'underline' }]}>
            {lm[1]}
          </Text>
        ) : (
          <Text key={i++} style={[base, { fontWeight: '600' }]}>
            {lm[1]}
          </Text>
        ),
      );
    } else {
      const code = tok.slice(1, -1);
      const el = readInline(code);
      const file = files?.[code];
      out.push(file ? <FileWords key={i++} file={file} style={[base, type.mono, { fontSize: 13.5, color: color.info, backgroundColor: tint.sky }]}>{` ${code} `}</FileWords> : el ? <InlineThing key={i++} el={el} /> : <Text key={i++} accessibilityHint="Copies this code" onPress={() => copy(code)} style={[base, type.mono, { fontSize: 13.5, color: color.claude, backgroundColor: tint.claude }]}>{` ${code} `}</Text>);
    }
    last = m.index + tok.length;
  }
  if (last < s.length) out.push(...withMath(s.slice(last), base, math, key, bold));
  return out;
}

/** Words that name a file of this conversation: a tap opens it. */
function FileWords({ file, style, children }: { readonly file: OutputView; readonly style: StyleProp<TextStyle>; readonly children: ReactNode }) {
  const topic = useContext(OutputsTopic);
  return (
    <Text accessibilityRole="link" accessibilityHint={`Opens ${file.name}`} onPress={() => openOutput(file, [file], undefined, topic)} style={style}>
      {children}
    </Text>
  );
}

export { CodeChip };

/** A Markdown table row's cells as written (`| a | b |`). */
const rowCells = (line: string): string[] =>
  line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim());
/** Its cells' words (no emphasis or code ticks): what a table view shows. */
const cells = (line: string): string[] => rowCells(line).map((c) => c.replace(/\*\*/g, '').replace(/`/g, ''));
const isRule = (line: string): boolean => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line);

/**
 * Claude's words: paragraphs, bullets, headings, Markdown tables (drawn as table views, as on the
 * Mac), pictures from the web, and what it drew (views, graphs, tasks: components/render), with
 * any other code folded into a chip. `at`: the conversation and turn, for a live view's rows.
 * `tasks`: a bare task key the board has ("BLG-98", "@BLG-98") is a live chip (BLG-109), and so is a
 * pasted "worktree:wt-…": your own words and your own Claude's only, as on the Mac (someone else's key
 * may be on their board).
 * `chats`: each chat the words name ("@Title (chat: <ref>)", or a bare "<owner>/<channel>") is the
 * chat's chip, as on the Mac (BLG-306). Only with the Mac's chat links on.
 */
export function Prose({ prose, color: tone = color.text, size = 15.5, at, tasks: withTasks = false, chats = false }: { readonly prose: ProseView; readonly color?: string; readonly size?: number; readonly at?: { topic: Topic; turn: string }; readonly tasks?: boolean; readonly chats?: boolean }) {
  const base = { ...type.body, fontSize: size, lineHeight: size * 1.42, color: tone };
  const index = useTaskIndex(withTasks);
  const tasks = withTasks && index.size ? index : undefined;
  // A pasted "worktree:wt-…" of yours: its chip (BLG-878), on the same terms as the task keys.
  const worktrees = useWorktreeIds(withTasks);
  const text = useMemo(() => (worktrees.size ? codeWorktreeRefs(prose.text, (id) => worktrees.has(id)) : prose.text), [prose.text, worktrees]);
  type Block = { kind: 'p'; lines: string[] } | { kind: 'ul'; items: string[] } | { kind: 'h'; text: string } | { kind: 'code'; n: number } | { kind: 'table'; lines: string[] } | { kind: 'img'; alt: string; src: string };
  const blocks: Block[] = [];
  const lines = (chats ? codeChatRefs(text) : text).split('\n');
  for (let li = 0; li < lines.length; li++) {
    const line = lines[li]!.trimEnd();
    const last = blocks.at(-1);
    const marker = /^\s*\[\[code:(\d+)\]\]\s*$/.exec(line);
    const bullet = /^\s*(?:[-*]|\d+\.) (.*)/.exec(line);
    const heading = /^#{1,3} (.*)/.exec(line) ?? /^\*\*([^*]+)\*\*:?$/.exec(line);
    // A picture on a line of its own: from the web, a file on the Mac (its ref), or a Mac path an older Mac left as written.
    const shown = /^\s*!?\[([^\]]*)\]\((?:<([^>]+)>|([^)\s]+))\)\s*$/.exec(line);
    // A video is a link to its ref (1.95): on a line of its own it's drawn, like a picture.
    const img = shown && (line.trimStart().startsWith('!') || prose.files?.[shown[3] ?? '']?.kind === 'video') ? shown : null;
    if (/^\s*\|.*\|\s*$/.test(line) && isRule(lines[li + 1] ?? '')) {
      // A table: its heading, the rule, and the rows after it.
      const t: string[] = [line];
      li += 1;
      while (li + 1 < lines.length && /^\s*\|.*\|\s*$/.test(lines[li + 1]!)) t.push(lines[++li]!);
      blocks.push({ kind: 'table', lines: t });
    } else if (!line.trim()) blocks.push({ kind: 'p', lines: [] });
    else if (marker) blocks.push({ kind: 'code', n: Number(marker[1]) });
    else if (img) blocks.push({ kind: 'img', alt: img[1]!, src: (img[2] ?? img[3])! });
    else if (heading) blocks.push({ kind: 'h', text: heading[1]! });
    else if (bullet) {
      if (last?.kind === 'ul') last.items.push(bullet[1]!);
      else blocks.push({ kind: 'ul', items: [bullet[1]!] });
    } else if (last?.kind === 'p') last.lines.push(line);
    else blocks.push({ kind: 'p', lines: [line] });
  }
  // The pictures and videos of these words, to swipe through once one is open.
  const media = blocks.flatMap((b) => (b.kind === 'img' && prose.files?.[b.src] ? [prose.files[b.src]!] : []));
  const shown = blocks.filter((b) => b.kind !== 'p' || b.lines.length);
  return (
    <View style={{ gap: 9 }}>
      {shown.map((b, bi) => {
        if (b.kind === 'code') {
          const c = prose.code[b.n];
          if (c?.block) return <Block key={bi} entry={c} {...(at ? { at: { ...at, block: b.n } } : {})} {...(prose.math ? { math: prose.math } : {})} />;
          return <CodeChip key={bi} lang={c?.lang} lines={c?.lines ?? 0} />;
        }
        if (b.kind === 'table') {
          const [head, ...rows] = b.lines;
          const view = tableView({ columns: cells(head!), rows: rows.map(cells) });
          if (view) return <ViewCard key={bi} view={view} />;
          // One no view takes (too many columns): a line per row, its cells apart, never the pipes.
          return (
            <Text key={bi} style={base}>
              {b.lines.map((l, li) => (
                <Fragment key={li}>
                  {li > 0 ? '\n' : ''}
                  {inline(rowCells(l).filter(Boolean).join('  ·  '), base, prose.math, tasks, prose.files)}
                </Fragment>
              ))}
            </Text>
          );
        }
        if (b.kind === 'img') return /^https?:\/\//.test(b.src) ? <WebImage key={bi} src={b.src} alt={b.alt} /> : b.src.startsWith('out:') ? <ShownFile key={bi} file={prose.files?.[b.src] ?? { ref: b.src, name: b.alt || 'Picture', kind: 'image' }} alt={b.alt} group={media} /> : <NotHere key={bi} alt={b.alt || b.src.split('/').pop() || 'Picture'} />;
        if (b.kind === 'h') {
          return (
            <Text key={bi} style={[base, { fontWeight: '700', marginTop: bi ? 4 : 0, marginBottom: -3 }]}>
              {inline(b.text, base, prose.math, tasks, prose.files)}
            </Text>
          );
        }
        if (b.kind === 'ul') {
          return (
            <View key={bi} style={{ gap: 6 }}>
              {b.items.map((item, li) => (
                <View key={li} style={{ flexDirection: 'row', gap: 10, paddingRight: 6 }}>
                  <View style={{ width: 5, height: 5, borderRadius: 3, backgroundColor: color.text3, marginTop: size * 0.6 }} />
                  <Text style={[base, { flex: 1 }]}>{inline(item, base, prose.math, tasks, prose.files)}</Text>
                </View>
              ))}
            </View>
          );
        }
        return (
          <Text key={bi} style={base}>
            {b.lines.map((l, li) => (
              <Fragment key={li}>
                {li > 0 ? '\n' : ''}
                {inline(l.replace(/\[\[code:(\d+)\]\]/g, (_, n) => `‹code · ${prose.code[Number(n)]?.lines ?? 0} lines›`), base, prose.math, tasks, prose.files)}
              </Fragment>
            ))}
          </Text>
        );
      })}
    </View>
  );
}

/** A picture from the web in Claude's words (a path on the Mac comes as an output instead). */
function WebImage({ src, alt }: { readonly src: string; readonly alt: string }) {
  return (
    <View style={{ borderRadius: 14, overflow: 'hidden', backgroundColor: color.sunken }}>
      <Image source={{ uri: src }} style={{ width: '100%', aspectRatio: 16 / 10 }} contentFit="cover" transition={200} accessibilityLabel={alt} />
      {alt ? <T v="caption" style={{ padding: 8 }}>{alt}</T> : null}
    </View>
  );
}


/** A picture an older computer couldn't hand out: a quiet tile with its name, never "!alt". */
function NotHere({ alt }: { readonly alt: string }) {
  const w = useComputerWords();
  return (
    <View style={{ borderRadius: 14, overflow: 'hidden', backgroundColor: color.sunken }}>
      <View style={{ width: '100%', aspectRatio: 16 / 10, alignItems: 'center', justifyContent: 'center' }}>
        <ImageIcon color={color.text3} size={22} />
      </View>
      <T v="caption" style={{ padding: 8 }}>{`${alt} · on ${w.the}`}</T>
    </View>
  );
}

/** A GIF or WebP up to this size plays in the words; a bigger one is a still until it's opened (mobile data). */
const PLAYS_UP_TO = 12 * 1024 * 1024;
/** A picture taller than this shape is drawn this high, and narrower: it never fills the screen. */
const TALL_UNDER = 0.8;
const TALL_HEIGHT = 440;

/**
 * A picture or video Claude showed (`out:…`, src/companion/shown-files.ts), at its own shape: a small
 * copy first (a video's is its first frame, with a play mark), and a tap opens it in the viewer. What
 * can move needs its whole file to play. One that can't be shown says why in a few words.
 */
function ShownFile({ file, alt, group }: { readonly file: OutputView; readonly alt: string; readonly group: readonly OutputView[] }) {
  const topic = useContext(OutputsTopic);
  const video = file.kind === 'video';
  const thumb = useFile(file.ref, 'thumb');
  const small = (file.size ?? 0) <= PLAYS_UP_TO;
  const moves = !video && /\.(gif|webp)$/i.test(file.name);
  // A computer that can't make a small copy of this kind says so: then the picture itself is fetched.
  const noThumb = thumb?.status === 'error' && /thumbnail|poster/i.test(thumb.error ?? '');
  const whole = useFile(!video && small && (moves || noThumb) ? file.ref : undefined, 'full');
  const uri = whole?.uri ?? thumb?.uri;
  const [aspect, setAspect] = useState(16 / 10);
  const failed = whole?.status === 'error' && !uri ? whole.error : thumb?.status === 'error' && !noThumb && !uri ? thumb.error : undefined;
  const words = [alt || (video || failed ? file.name : ''), failed ?? (!small && (moves || noThumb) ? `${sizeOf(file.size)}, tap to open` : '')].filter(Boolean).join(' · ');
  const waits = !uri && !failed && !(noThumb && (video || !small));
  return (
    <Press haptics={false} disabled={Boolean(failed)} onPress={() => openOutput(file, group, undefined, topic)} accessibilityLabel={`${alt || file.name}${video ? ', video' : ''}`} style={{ width: uri && aspect < TALL_UNDER ? TALL_HEIGHT * aspect : '100%', borderRadius: 14, overflow: 'hidden', backgroundColor: color.sunken }}>
      {uri ? (
        <View>
          <Image source={{ uri }} style={{ width: '100%', aspectRatio: aspect }} contentFit="cover" transition={200} onLoad={(e) => e.source.width && e.source.height && setAspect(Math.max(0.5, Math.min(3, e.source.width / e.source.height)))} />
          {video ? <PlayMark size={52} /> : null}
        </View>
      ) : (
        <View style={{ width: '100%', aspectRatio: failed ? 4 : 16 / 10, alignItems: 'center', justifyContent: 'center' }}>
          {waits ? <ActivityIndicator color={color.text3} /> : video && !failed ? <PlayMark size={52} /> : video ? <Film color={color.text3} size={22} /> : <ImageIcon color={color.text3} size={22} />}
        </View>
      )}
      {words ? <T v="caption" style={{ padding: 8 }}>{words}</T> : null}
    </Press>
  );
}

/** The live step: a calm dot and the step's words, changed in place (no rolling, nothing jumps). */
export function StepTicker({ step, tone = 'peach', size = 13.5 }: { readonly step?: string; readonly tone?: Tone; readonly size?: number }) {
  if (!step) return null;
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, height: size * 1.6, overflow: 'hidden' }}>
      <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: toneInk(tone) }} />
      <View style={{ flex: 1 }}>
        <T v="callout" c={toneInk(tone)} numberOfLines={1} style={{ fontSize: size, fontWeight: '600', fontVariant: ['tabular-nums'] }}>
          {step}
        </T>
      </View>
    </View>
  );
}

/** Sub-agents as small lavender dots: filled while running, hollow when done. */
export function AgentDots({ count, done = 0 }: { readonly count: number; readonly done?: number }) {
  return (
    <View style={{ flexDirection: 'row', gap: 3, alignItems: 'center' }}>
      {Array.from({ length: Math.min(count, 6) }, (_, i) => (
        <View key={i} style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: color.subagent }} />
      ))}
      {Array.from({ length: Math.min(done, 6) }, (_, i) => (
        <View key={`d${i}`} style={{ width: 6, height: 6, borderRadius: 3, borderWidth: 1.5, borderColor: color.subagent }} />
      ))}
    </View>
  );
}

const STATUS: Record<string, { Icon: typeof Bot; tone: Tone }> = {
  working: { Icon: Hourglass, tone: 'peach' },
  waiting: { Icon: CircleAlert, tone: 'butter' },
  failed: { Icon: CircleAlert, tone: 'rose' },
  idle: { Icon: MessageSquare, tone: 'plain' },
  done: { Icon: Check, tone: 'mint' },
};
export const statusIcon = (s: string) => STATUS[s] ?? STATUS.idle!;

/** A conversation in a list (Home's Running now). */
/** "↑3": commits in a worktree its open PR doesn't have (BLG-840), the Mac row's chip; its label says it in words. */
export function NotOnPrChip({ gap }: { readonly gap: NonNullable<ConvSummary['notOnPr']> }) {
  return (
    <View accessibilityLabel={notOnPrWords(gap)} style={{ flexDirection: 'row', alignItems: 'center', gap: 2, height: 24, paddingHorizontal: 8, borderRadius: 12, backgroundColor: tint.sky }}>
      <ArrowUp color={color.info} size={12} strokeWidth={2.2} />
      <T v="caption" c={color.info} style={{ fontWeight: '700' }}>
        {gap.count}
      </T>
    </View>
  );
}

/** "3 commits not on PR #398". */
export const notOnPrWords = (gap: NonNullable<ConvSummary['notOnPr']>): string => `${gap.count} commit${gap.count === 1 ? '' : 's'} not on PR #${gap.pr}`;

/** A row of sub-agent chips under a turn. */
export function AgentChips({ agents, onOpen }: { readonly agents: readonly SubAgentView[]; readonly onOpen: (a: SubAgentView) => void }) {
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
      {agents.map((a) => {
        const t: Tone = a.status === 'running' ? 'lavender' : a.status === 'failed' ? 'rose' : 'mint';
        const Icon = a.status === 'done' ? Check : a.status === 'failed' ? CircleAlert : Bot;
        return (
          <Press key={a.id} onPress={() => onOpen(a)} style={{ flexDirection: 'row', alignItems: 'center', gap: 7, height: 34, paddingHorizontal: 12, borderRadius: 17, backgroundColor: tint[t] }}>
            <Icon color={toneInk(t)} size={15} strokeWidth={1.9} />
            <T v="caption" c={toneInk(t)} numberOfLines={1} style={{ fontWeight: '600', maxWidth: 200 }}>
              {a.title}
            </T>
            {a.outputs.length ? (
              <T v="caption" c={toneInk(t)} style={{ opacity: 0.7, fontWeight: '700' }}>
                {a.outputs.length}
              </T>
            ) : null}
          </Press>
        );
      })}
    </View>
  );
}
