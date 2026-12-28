import { useMemo, useState } from 'react';
import { BOT_NAME_MAX, botChannel, botOf, isNewborn } from '@beluga/core/sentinel/bot.js';
import { CLAUDE_CHANGED, type Sentinel, awayWords, lastRunOf, scheduleSentence } from '@beluga/core/sentinel/model.js';
import { Attention } from '../../chat/Attention.js';
import { FriendNeeds } from '../friend/FriendNeeds.js';
import { ChatLog } from '../../chat/ChatLog.js';
import { Composer } from '../../chat/Composer.js';
import { SpeakerContext } from '../../chat/speaker.js';
import { RunsOnLabel } from '../../chat/RunsOn.js';
import { Icon } from '../../components/Icon.js';
import { type ActionItem, ActionsDropdown } from '../../components/SpecMenu.js';
import { Button, IconButton, Tip } from '../../components/ui.js';
import { useActions } from '../../lib/actions.js';
import { useApp } from '../../lib/beluga.js';
import { useOpenFolderLabel } from '../../lib/remote-open.js';
import { useSentinelMoveTo } from '../move-to.js';
import { LockButton, PlaceTag, useShareItem } from '../place.js';
import { NOTIFY_LABEL, nextText, troubleOf } from '../sentinel-model.js';
import { useNameDraft } from '../use-draft.js';
import { useRunsFolder, useSentinelActions } from '../use-sentinel.js';
import { useDark } from '../../lib/use-dark.js';
import { useClock } from '../../lib/window-active.js';
import { AtAGlance } from './AtAGlance.js';
import { Creature, CreatureFace, coatStyle } from './Creature.js';
import { Falling } from './Fall.js';
import { glanceOf } from './glance.js';
import { Leap } from './Leap.js';
import { LookPicker } from './LookPicker.js';
import { useMood } from './use-mood.js';
import { Water } from './Water.js';
import v from '../../views/views.module.css';
import s from './bot.module.css';

/**
 * A sentinel's own chat: who it is on top, what it told you and you told it, and the message box.
 * While it sleeps, a line above the box says so and wakes it. New, it asks what it should do.
 */
export function BotChat({ item }: { item: Sentinel }) {
  const channel = botChannel(item.id);
  const me = botOf(item);
  const building = useBuilding(item);
  const speaker = useMemo(
    () => ({
      name: me.name,
      face: (
        <span className={s.face}>
          <CreatureFace bot={me} size={30} />
        </span>
      ),
    }),
    [me.name, me.species, me.tint],
  );
  return (
    <div className={s.talk}>
      <BotHead item={item} />
      <SpeakerContext.Provider value={speaker}>
        <div className={v.chat} data-drop-zone>
          <ChatLog key={channel} channel={channel} empty={<Meet item={item} />} />
          {building ? (
            <Falling bot={me} size={138}>
              {me.name} is on the way
            </Falling>
          ) : null}
          <Attention channel={channel} planInChat />
          <FriendNeeds item={item} inChat />
          <Waking item={item} />
          <Composer />
        </div>
      </SpeakerContext.Provider>
    </div>
  );
}

/** It has no job yet and works on that: it is still falling (Fall.tsx). */
const useBuilding = (item: Sentinel): boolean => useMood(item) === 'working' && isNewborn(item);

/** Its face (click it to change how it looks), its name (renamed in place), what it does and when it does it next. */
export function BotHead({ item }: { item: Sentinel }) {
  const a = useSentinelActions();
  const actions = useActions();
  const me = botOf(item);
  const mood = useMood(item);
  const building = useBuilding(item);
  // It was on its way as you watched: it comes down into its own water.
  const [fell, setFell] = useState(building);
  if (building && !fell) setFell(true);
  const now = useClock(true, 30_000);
  const items = useApp((st) => st.sentinel.items);
  const others = useMemo(() => items.filter((x) => x.id !== item.id).map(botOf), [items, item.id]);
  const next = useApp((st) => st.sentinel.nextAt[item.id]);
  const details = useApp((st) => st.view.kind === 'sentinel_page' && Boolean(st.view.details));
  const folder = useRunsFolder();
  const runsFolder = useOpenFolderLabel('Open the Runs Folder', 'Copy the Runs Folder’s Path');
  const moveTo = useSentinelMoveTo(item);
  const share = useShareItem();
  const theirs = item.from?.edit === false;
  const name = useNameDraft(me.name, (said) => void a.act(() => a.update(item.id, { bot: { name: said } })));
  const job = useNameDraft(item.name, (said) => void a.act(() => a.update(item.id, { name: said })));
  const more: ActionItem[] = theirs
    ? share(item)
    : [
        ...(item.paused ? [] : [{ label: 'Pause', icon: 'pause' as const, hint: 'It sleeps until you turn it on again', onSelect: () => void a.setPaused(item, true) }]),
        ...(item.friend ? [] : [{ label: 'Duplicate', icon: 'copy' as const, onSelect: () => void a.duplicate(item) }]),
        { label: 'Copy as JSON', icon: 'copy', onSelect: () => a.copyJson(item) },
        ...share(item),
        ...(folder && !item.from ? [{ label: runsFolder, icon: 'folder' as const, onSelect: () => a.openFolder(folder) }] : []),
        ...(moveTo ? [moveTo] : []),
        ...(item.from?.mine === false ? [] : [{ label: 'Delete…', danger: true, separate: true, onSelect: () => a.remove(item, () => a.openList()) }]),
      ];
  const thinking = useApp((st) => st.sentinel.thinking?.[item.id] !== undefined);
  const dark = useDark();
  const state = useApp((st) => st.sentinel);
  const about = glanceOf(state, item, now);
  const when = thinking ? 'Thinking…' : isNewborn(item) ? 'No job yet' : scheduleSentence(item.trigger, (id) => items.find((x) => x.id === id)?.name);
  return (
    <header className={s.head} style={coatStyle(me.tint, dark)} data-perk>
      <Water />
      <LookPicker bot={me} others={others} disabled={theirs} onChange={(bot) => void a.act(() => a.update(item.id, { bot }))}>
        <button type="button" className={s.portrait} aria-label={`Change who ${me.name} is`} title={theirs ? undefined : 'Its name, look and personality'} disabled={theirs}>
          {building ? null : fell ? (
            <span className={s.dropsIn}>
              <Leap way="drops">
                <Creature bot={me} mood={mood} size={62} />
              </Leap>
            </span>
          ) : (
            <Creature bot={me} mood={mood} size={62} />
          )}
          {theirs ? null : (
            <span className={s.brush} aria-hidden="true">
              <Icon name="palette" size={10} />
            </span>
          )}
        </button>
      </LookPicker>
      <div className={s.who}>
        <input
          className={s.name}
          value={name.text}
          size={Math.max(4, name.text.length)}
          maxLength={BOT_NAME_MAX}
          aria-label="Name"
          readOnly={theirs}
          spellCheck={false}
          onChange={(e) => name.change(e.target.value)}
          onBlur={name.flush}
          onKeyDown={(e) => {
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          }}
        />
        <span className={s.job}>
          {isNewborn(item) ? null : (
            <input
              className={s.jobName}
              value={job.text}
              size={Math.max(4, job.text.length)}
              maxLength={80}
              aria-label="What it does"
              readOnly={theirs}
              spellCheck={false}
              onChange={(e) => job.change(e.target.value)}
              onBlur={job.flush}
              onKeyDown={(e) => {
                if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
              }}
            />
          )}
          <span title={next !== undefined && !item.paused ? `Next ${nextText(next, now)}` : undefined}>{when}</span>
        </span>
      </div>
      <span className={s.grow} />
      {about?.kind === 'number' || about?.kind === 'bars' ? (
        <span className={s.glance}>
          <AtAGlance of={about} big />
        </span>
      ) : null}
      {item.from ? (
        <>
          <PlaceTag item={item} lock={false} />
          <LockButton item={item} />
        </>
      ) : (
        // Seen on another computer's page: which one. Here it goes without saying.
        <span className={s.where}>
          <RunsOnLabel tip="It lives on this computer until you move it." inBox />
        </span>
      )}
      {theirs || isNewborn(item) ? null : <IconButton icon="bulb" label="What can you do for me?" disabled={mood === 'working'} onClick={() => actions.submit(WHAT_CAN_YOU_DO)} />}
      {theirs || isNewborn(item) ? null : (
        <Tip label={item.paused ? 'Once now, even though it sleeps' : 'Once now, whatever its schedule'}>
          <Button size="regular" icon="play" disabled={mood === 'working'} onClick={() => void a.runNow(item)}>
            Run Now
          </Button>
        </Tip>
      )}
      {theirs ? null : (
        <Tip label="Its steps, runs, memory and limits">
          <Button size="regular" icon="panelRight" aria-pressed={details} onClick={() => actions.run({ type: 'view', view: { kind: 'sentinel_page', id: item.id, ...(details ? {} : { details: true }) } })}>
            Details
          </Button>
        </Tip>
      )}
      <ActionsDropdown items={more}>
        <IconButton size="small" icon="more" label={`More for ${me.name}`} />
      </ActionsDropdown>
    </header>
  );
}

/** Above the message box while it isn't awake, or can't do its job: why, and the one thing to do about it. */
function Waking({ item }: { item: Sentinel }) {
  const a = useSentinelActions();
  const me = botOf(item).name;
  const state = useApp((st) => st.sentinel);
  if (isNewborn(item)) return null;
  const trouble = item.away ? `${awayWords(item.away)}.` : troubleOf(state, item);
  if (!item.paused) {
    return trouble ? (
      <div className={s.waking} data-tone="error" role="status" data-testid={item.away ? 'sentinel-away' : 'sentinel-trouble'}>
        <Icon name={item.away ? 'folder' : 'alert'} size={14} />
        <span className={s.wakingText}>{trouble}</span>
      </div>
    ) : null;
  }
  const changed = item.pausedWhy === CLAUDE_CHANGED;
  const stopped = item.pausedWhy && !changed;
  const ran = lastRunOf(state, item.id);
  // Never run yet: what it understood, to look over before anything happens.
  if (!stopped && !changed && !ran) return <Plan item={item} />;
  return (
    <div className={s.waking} data-tone={stopped ? 'error' : 'info'} role="status" data-testid={changed ? 'sentinel-claude-changed' : 'sentinel-asleep'}>
      <span className={s.wakingText}>
        {stopped ? <strong>{item.pausedWhy}.</strong> : changed ? <strong>What {me} may do has changed.</strong> : <strong>{me} is asleep.</strong>} {stopped ? 'Fix what it needs, then wake it.' : changed ? 'Look it over in Details, then turn it on.' : 'Nothing runs until you turn it on.'}
      </span>
      <Button size="large" variant="primary" icon="play" onClick={() => void a.setPaused(item, false)}>
        {stopped ? 'Resume' : 'Turn On'}
      </Button>
    </div>
  );
}

/** What a new one is going to do, in a few lines: when, what, how you hear of it, and that it thinks in between. */
function Plan({ item }: { item: Sentinel }) {
  const a = useSentinelActions();
  const names = useApp((st) => st.sentinel.items);
  const me = botOf(item).name;
  // Telling you is the third line.
  const work = item.steps.filter((x) => x.kind !== 'notify');
  const does = work.length ? work : item.steps;
  const lines = [
    { label: 'When', text: scheduleSentence(item.trigger, (id) => names.find((x) => x.id === id)?.name) },
    { label: 'Does', text: does.map((x, i) => (i ? x.name.charAt(0).toLowerCase() + x.name.slice(1) : x.name)).join(', then ') },
    { label: 'Tells you', text: item.notify === 'off' ? 'Here, in this chat' : `Here, and ${NOTIFY_LABEL[item.notify].toLowerCase().replace('mac', 'Mac').replace(/^(?!on )/, 'on your ')}` },
  ];
  const pace = botOf(item).thinks ?? 'off';
  if (pace !== 'off') lines.push({ label: 'Thinks', text: pace === 'calm' ? 'Now and then, three times a day at most' : 'Whenever it matters, twelve times a day at most' });
  return (
    <div className={s.plan} role="status" data-testid="sentinel-asleep">
      <dl className={s.planLines}>
        {lines.map((x) => (
          <div key={x.label}>
            <dt>{x.label}</dt>
            <dd>{x.text}</dd>
          </div>
        ))}
      </dl>
      <div className={s.planFoot}>
        <span className={s.wakingText}>Nothing runs until you turn {me} on. Not right? Say what to change.</span>
        {/* Something has to post to it: the steps for that. */}
        <Button size="large" onClick={() => (item.trigger.kind === 'webhook' ? a.openDetails(item.id) : void a.runNow(item))}>
          {item.trigger.kind === 'webhook' ? 'Connect It' : 'Try It Once'}
        </Button>
        <Button size="large" variant="primary" icon="play" onClick={() => void a.setPaused(item, false)}>
          Turn On
        </Button>
      </div>
    </div>
  );
}

/** What it could be asked first, by what it is. */
const FIRST_JOBS = ['Every weekday morning, tell me what changed in my projects and what needs me first', 'Tell me the moment my website stops answering', 'When a PDF lands in Downloads, tell me in one line what it is', 'Every Friday, write a short report of the week', 'I don’t know yet. What can you do for me?'];
const WHAT_CAN_YOU_DO = 'What can you do for me?';
const FIRST_ASKS = [WHAT_CAN_YOU_DO, 'What did you find last?', 'Run at another time', 'What do you remember?'];

/** The chat before anyone wrote in it: it introduces itself. */
function Meet({ item }: { item: Sentinel }) {
  const me = botOf(item);
  const actions = useActions();
  const mood = useMood(item);
  const [sent, setSent] = useState(false);
  const newborn = isNewborn(item);
  return (
    <div className={s.meet} data-testid="bot-meet" data-perk>
      <Creature bot={me} mood={mood === 'asleep' && newborn ? 'idle' : mood} size={168} />
      <h2 className={s.meetTitle}>{newborn ? `Hi, I’m ${me.name}. What should I do for you?` : `Hi, I’m ${me.name}.`}</h2>
      <p className={s.meetLine}>{newborn ? 'Say it in your own words. I’ll set myself up and tell you when I’m ready.' : `I do “${item.name}”. What I find comes here from now on, and you can tell me anything.`}</p>
      <div className={s.starts}>
        {(newborn ? FIRST_JOBS : FIRST_ASKS).map((x) => (
          <button key={x} type="button" className={s.start} disabled={sent} onClick={() => (setSent(true), actions.submit(x))}>
            {x}
          </button>
        ))}
      </div>
    </div>
  );
}
