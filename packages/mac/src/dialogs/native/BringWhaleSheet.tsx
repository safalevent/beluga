import { useEffect, useRef, useState } from 'react';
import { type BringPick, BOT_APP_NAME, type BroughtAs, type BroughtBot, type BroughtFolder, type BroughtPlace } from '@beluga/core/sentinel/bring-over/model.js';
import { LEARNED_AT_MOST, scheduleSentence } from '@beluga/core/sentinel/model.js';
import type { Args } from '@beluga/ipc/api.js';
import { Icon } from '../../components/Icon.js';
import { Button } from '../../components/ui.js';
import { tildePath } from '../../layout/outside-model.js';
import { useApi, useApp, useMachine } from '../../lib/beluga.js';
import { pickFolders } from '../../lib/projects.js';
import { StepLine } from '../../sentinel/friend/Offers.js';
import { useSentinelActions } from '../../sentinel/use-sentinel.js';
import { Check, Sheet } from './parts.js';
import { Fold } from './ShareWhaleSheet.js';
import f from '../../sentinel/friend/friend.module.css';
import b from './bring-whale.module.css';
import n from './share-scene.module.css';
import s from './sharing.module.css';

const AS: Readonly<Record<BroughtAs, string>> = { instructions: 'Instructions', personality: 'Personality', memory: 'Memory', skill: 'Skill, to read', reference: 'Notes, to read' };

const words = (err: unknown): string => (err instanceof Error ? err.message.replace(/^Error: /, '') : String(err));
const count = (k: number, one: string, more = `${one}s`): string => `${k} ${k === 1 ? one : more}`;
/** Its times that were on there; nothing about you is ticked for you. */
const asPicked = (bot: BroughtBot): BringPick => ({ id: bot.id, times: bot.times.filter((t) => t.trigger && t.on).map((t) => t.id), facts: [] });
const toggled = (all: readonly string[], one: string, yes: boolean): readonly string[] => (yes ? [...all.filter((x) => x !== one), one] : all.filter((x) => x !== one));

/**
 * Bring One from Another App: a folder first (one found at its usual place, or yours to pick), then all
 * that is in it, what comes along and what doesn't, before anything is made. One button makes the ticked ones.
 */
export function BringWhaleSheet({ close }: { readonly close: () => void }) {
  const api = useApi();
  const a = useSentinelActions();
  const machine = useMachine();
  const home = useApp((st) => st.home);
  const [places, setPlaces] = useState<readonly BroughtPlace[]>();
  const [seen, setSeen] = useState<BroughtFolder>();
  const [picks, setPicks] = useState<readonly BringPick[]>([]);
  const [busy, setBusy] = useState<'looking' | 'making'>();
  const [problem, setProblem] = useState<string>();
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    api.sentinel.bringPlaces().then((p) => here.current && setPlaces(p as readonly BroughtPlace[]), () => here.current && setPlaces([]));
    return () => void (here.current = false);
  }, [api]);

  const look = async (dir: string, kept: readonly BringPick[] = []): Promise<void> => {
    setBusy('looking');
    try {
      const got = (await api.sentinel.bringLook(dir)) as BroughtFolder;
      if (!here.current) return;
      setSeen(got);
      // Several: you say which. Looked at again: what you ticked stays, as far as it is still there.
      const again = kept.flatMap((p) => {
        const bot = got.bots.find((x) => x.id === p.id);
        return bot ? [{ id: p.id, times: p.times.filter((t) => bot.times.some((x) => x.id === t && x.trigger)), facts: p.facts.filter((x) => bot.facts.includes(x)) }] : [];
      });
      setPicks(again.length ? again : got.bots.length === 1 ? [asPicked(got.bots[0]!)] : []);
    } catch (err) {
      if (here.current) setProblem(words(err));
    } finally {
      if (here.current) setBusy(undefined);
    }
  };
  const choose = async (): Promise<void> => {
    setProblem(undefined);
    try {
      const picked = await pickFolders('Choose the folder of the bot', { machine });
      if (picked?.[0]) await look(picked[0]);
    } catch (err) {
      setProblem(words(err));
    }
  };
  const whales = picks.reduce((k, p) => k + Math.max(1, p.times.length), 0);
  const bring = async (): Promise<void> => {
    if (!seen || !picks.length || busy) return;
    setBusy('making');
    setProblem(undefined);
    try {
      const ids = (await api.sentinel.bringMake(seen.dir, seen.version, picks as Args<'sentinel.bringMake'>[2])) as readonly string[];
      close();
      if (ids.length === 1) a.open(ids[0]!);
      else a.openList();
    } catch (err) {
      setProblem(words(err));
      // The folder may have changed: what it shows is what is there now.
      await look(seen.dir, picks);
    }
  };

  if (!seen) {
    return (
      <Sheet
        title="Bring One from Another App"
        icon="sentinel"
        close={close}
        footer={
          <>
            <span className={f.stays}>Nothing is made before you have seen it.</span>
            <Button onClick={close}>Cancel</Button>
            <Button variant="primary" disabled={busy !== undefined} onClick={() => void choose()}>
              {busy ? 'Looking…' : 'Choose Folder…'}
            </Button>
          </>
        }
      >
        <div className={s.stack}>
          <p className={n.means}>Pick the folder of a bot. Its instructions, its memory and its schedules become a whale. This works with OpenClaw, Hermes Agent, and any folder with Markdown instructions, such as AGENTS.md or SOUL.md.</p>
          {places?.length ? (
            <div className={b.places} role="group" aria-label="Found on this computer">
              {places.map((p) => (
                <button key={p.dir} type="button" className={b.place} disabled={busy !== undefined} onClick={() => (setProblem(undefined), void look(p.dir))}>
                  <Icon name="folder" size={16} />
                  <span>
                    <strong>{BOT_APP_NAME[p.app]}</strong>
                    <span>{`${tildePath(home, p.dir)} · ${count(p.bots, 'bot')}`}</span>
                  </span>
                  <Icon name="chevronRight" size={11} />
                </button>
              ))}
            </div>
          ) : null}
          {problem ? <Problem text={problem} /> : null}
        </div>
      </Sheet>
    );
  }
  return (
    <Sheet
      wide
      title="Bring One from Another App"
      subtitle={tildePath(home, seen.dir)}
      icon="sentinel"
      close={close}
      footer={
        <>
          <button type="button" className={b.back} onClick={() => (setSeen(undefined), setPicks([]), setProblem(undefined))}>
            Another Folder
          </button>
          <Button onClick={close}>Cancel</Button>
          <Button variant="primary" disabled={!picks.length || busy !== undefined} onClick={() => void bring()}>
            {busy === 'making' ? 'Making…' : !seen.bots.length ? 'Nothing to Bring' : !picks.length ? 'Tick a Bot' : whales === 1 ? 'Bring It Over' : `Bring ${whales} Whales Over`}
          </Button>
        </>
      }
    >
      <div className={s.stack} data-bring={seen.app}>
        {problem ? <Problem text={problem} /> : null}
        <p className={n.means}>
          {seen.bots.length
            ? 'Another program wrote these texts, and they become the whale’s instructions: read them first. A whale you bring over sleeps until you wake it, and it may only look.'
            : 'Beluga found no bot in this folder. A bot’s folder has a file such as AGENTS.md, SOUL.md or IDENTITY.md in it.'}
        </p>
        {seen.bots.map((bot) => (
          <Bot key={bot.id} bot={bot} alone={seen.bots.length === 1} pick={picks.find((p) => p.id === bot.id)} onPick={(p) => setPicks((was) => [...was.filter((x) => x.id !== bot.id), ...(p ? [p] : [])])} />
        ))}
        {seen.left.length ? (
          <div className={n.folds}>
            <Left left={seen.left} label="What else stays in the folder" />
          </div>
        ) : null}
      </div>
    </Sheet>
  );
}

function Bot({ bot, alone, pick, onPick }: { bot: BroughtBot; alone: boolean; pick: BringPick | undefined; onPick: (p: BringPick | undefined) => void }) {
  const mapped = bot.times.filter((t) => t.trigger);
  const lost = bot.times.filter((t) => !t.trigger);
  const left = [...lost.map((t) => ({ what: `“${t.name}” (${t.said})`, why: t.why ?? '' })), ...bot.left];
  const name = bot.name ?? (bot.id === '.' ? 'The main bot' : 'A bot without a name');
  const sum = [count(bot.texts.length, 'text'), bot.times.length ? `${count(mapped.length, 'schedule')}${lost.length ? ` of ${bot.times.length}` : ''}` : 'no schedule'].join(', ');
  return (
    <section className={b.bot} aria-label={name}>
      {alone ? (
        <p className={b.name}>
          <strong>{name}</strong>
          <span>{sum}</span>
        </p>
      ) : (
        <Check checked={pick !== undefined} onChange={(yes) => onPick(yes ? asPicked(bot) : undefined)} label={name} detail={`${bot.label} · ${sum}`} />
      )}
      {pick ? (
        <>
          <div className={b.times} role="group" aria-label="When it runs">
            {mapped.map((t) => (
              <Check key={t.id} checked={pick.times.includes(t.id)} onChange={(yes) => onPick({ ...pick, times: toggled(pick.times, t.id, yes) })} label={t.name} detail={`${scheduleSentence(t.trigger!)}${t.on ? '' : ' · it was off there'}`} />
            ))}
            {pick.times.length > 1 ? <span className={b.note}>{`A whale has one schedule, so these are ${pick.times.length} whales with the same instructions. The first keeps the name.`}</span> : null}
            {pick.times.length ? null : <span className={b.note}>It runs when you start it. Tell it in its chat when to run by itself.</span>}
          </div>
          {bot.keys ? (
            <p className={n.warn} role="note">
              <Icon name="lock" size={15} />
              <span>{`${count(bot.keys, 'thing')} that ${bot.keys === 1 ? 'looks' : 'look'} like a key ${bot.keys === 1 ? 'was' : 'were'} taken out of its texts. Put a key in the whale’s variables.`}</span>
            </p>
          ) : null}
          <div className={n.folds}>
            {bot.texts.length ? (
              <Fold icon="file" label={`Read what comes along: ${count(bot.texts.length, 'text')}`} start={alone}>
                <ol className={f.steps}>
                  {bot.texts.map((t, i) => (
                    <StepLine key={t.file} name={t.file} kind={`${AS[t.as]}${t.cut ? ', its start' : ''}`} text={t.text} start={alone && i === 0} />
                  ))}
                  {mapped.filter((t) => pick.times.includes(t.id)).map((t) => (
                    <StepLine key={`time ${t.id}`} name={t.name} kind="What it is asked" text={t.prompt} />
                  ))}
                </ol>
              </Fold>
            ) : null}
            {bot.facts.length ? (
              <Fold icon="person" label={pick.facts.length ? `${count(pick.facts.length, 'line')} about you ${pick.facts.length === 1 ? 'comes' : 'come'} along` : 'Lines about you: tick what it may know'}>
                {bot.facts.map((x) => (
                  <Check key={x} checked={pick.facts.includes(x)} onChange={(yes) => (yes && pick.facts.length >= LEARNED_AT_MOST ? undefined : onPick({ ...pick, facts: toggled(pick.facts, x, yes) }))} label={x} />
                ))}
              </Fold>
            ) : null}
            {left.length ? <Left left={left} label={`${left.length === 1 ? '1 thing doesn’t' : `${left.length} things don’t`} come along`} /> : null}
          </div>
        </>
      ) : null}
    </section>
  );
}

const Left = ({ left, label }: { left: BroughtBot['left']; label: string }) => (
  <Fold icon="info" label={label}>
    {left.map((x) => (
      <span key={`${x.what} ${x.why}`} className={b.left}>
        <strong>{x.what}</strong>
        <span>{`${x.why}.`}</span>
      </span>
    ))}
  </Fold>
);

const Problem = ({ text }: { text: string }) => (
  <p className={n.warn} role="alert">
    <Icon name="info" size={15} />
    <span>{text}</span>
  </p>
);
