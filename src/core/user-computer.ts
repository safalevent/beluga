import { teamBehind } from '../factory/sentinel-rule.js';
import { PictureReaders } from '../agent/runtime/reads-pictures.js';
import type { AskUserComputer } from '../agent/user-computer-tool.js';
import { memberAsksOf } from '../factory/ask-member.js';
import { hostFactoriesOf } from '../factory/host.js';
import type { AnswerPicture, ComputerWant } from '../shared/computer-ask.js';
import { branchWant, fileWant } from './send-to-member.js';
import type { Session } from './session.js';

/** What was asked for, in a line of the chat. */
function wantWords(w: ComputerWant): string {
  if (w.kind === 'projects') return 'its projects and their git status';
  if (w.kind === 'find') return `its tools for “${w.query}”`;
  if (w.kind === 'tool') return `\`${w.tool.split('__').slice(1).join(' ')}\``;
  if (w.kind === 'take') return 'this chat, to continue it there';
  if (w.kind === 'branch') return `a push of \`${w.branch}\``;
  if (w.kind === 'save') return `a place for \`${w.name}\``;
  return `${w.kind === 'run' ? `\`${w.command}\`` : `\`${w.path}\``}${w.project ? ` in ${w.project}` : ''}`;
}
const size = (text: string, pictures: readonly AnswerPicture[] = []): string =>
  `${text.length < 1024 ? `${text.length} characters` : `${Math.round(text.length / 1024)} KB`}${pictures.length ? ` and ${pictures.length === 1 ? 'a picture' : `${pictures.length} pictures`}` : ''}`;

const readers = new PictureReaders();

/** The run's model reads pictures. A local one is the item's own (a factory's runner), or the one picked in Settings. */
async function readsPictures(session: Session, channel: string): Promise<boolean> {
  const on = session.host.runModel?.(channel);
  if (!on) return false;
  const target = on.target ?? session.local?.resolve(on.model);
  return readers.reads({ ...on, ...(target ? { target } : {}) });
}

/**
 * On a factory: the user_computer tool of the run in `channel` (BLG-1701), when a member's own
 * message started it; undefined otherwise. The member is read again at each call, so a run another
 * member wrote into reaches nobody's computer. The chat says what was asked for and what came.
 */
export function userComputerOf(session: Session, channel: string): AskUserComputer | undefined {
  const asks = memberAsksOf(session);
  if (!asks || !session.host.memberRun?.(channel)) return undefined;
  // An unlocked sentinel's chat: anyone may have written what the agent read there, so it reaches nobody's computer.
  if (teamBehind(session.store.getState().projects, channel)) return undefined;
  return async (asked) => {
    // Before the member is read: a local model's server may take a while to say.
    const want: ComputerWant =
      asked.kind === 'push_branch'
        ? await branchWant(session, channel, asked.project)
        : asked.kind === 'send_file'
          ? await fileWant(session, channel, asked)
          : asked.kind === 'tool' && (await readsPictures(session, channel))
            ? { ...asked, pictures: true }
            : asked;
    const run = session.host.memberRun(channel);
    if (!run) return { text: 'Not available now: somebody else wrote in this turn too, so it is not only that user’s. Go on without it.' };
    const name = hostFactoriesOf(session)[0]?.members.find((m) => m.peerId === run.member)?.name ?? 'The member';
    const say = (text: string, level: 'info' | 'warn' = 'info'): void => session.store.dispatch({ type: 'system', channel, text, level });
    const what = wantWords(want);
    const answer = await asks.ask({ member: run.member, chat: channel, want, signal: run.signal, onAsking: () => say(`Asked ${name} for ${what} on their computer. Waiting for their answer there.`) });
    switch (answer.state) {
      case 'sent':
        if (want.kind === 'branch' || want.kind === 'save' || want.kind === 'take') {
          say(want.kind === 'take' ? `This chat continues on ${name}’s computer once this turn ends.` : answer.text);
          return { text: answer.text };
        }
        say(`${name}’s computer sent ${what} (${size(answer.text, answer.pictures)}).`);
        return { text: answer.text, ...(answer.pictures ? { pictures: answer.pictures } : {}) };
      case 'offline':
        say(`${name}’s computer is offline or asleep, so it didn’t send ${what}.`, 'warn');
        return { text: `${name}’s computer is offline or asleep. Go on with what you can do here, and say what is missing.` };
      case 'old':
        return { text: `Beluga on ${name}’s computer is too old for this: they update it there. Go on without it.` };
      case 'not_here':
        return { text: `${name}’s computer answers only for a chat they wrote in from there, for some hours after. Go on without it, or ask them to write here from that computer.` };
      default:
        say(`${name}’s computer didn’t send ${what}${answer.state === 'declined' ? ': declined' : answer.state === 'unanswered' ? ': no answer yet' : ''}.`);
        return { text: answer.text };
    }
  };
}

/** On a factory: the computers of the member the run in `channel` works for that are linked now, by name (BLG-1748). */
export function memberComputersOf(session: Session, channel: string): string[] {
  if (teamBehind(session.store.getState().projects, channel)) return [];
  const run = session.host.memberRun?.(channel);
  return run ? (memberAsksOf(session)?.computers(run.member) ?? []) : [];
}

/** Ask one of them to take this chat once its turn ends → what the agent hears. */
export async function continueOnMembers(session: Session, channel: string, computer: string): Promise<string> {
  const asks = memberAsksOf(session);
  const run = teamBehind(session.store.getState().projects, channel) ? undefined : session.host.memberRun(channel);
  if (!asks || !run) throw new Error('Only the user’s own message moves this chat to their computer.');
  const say = (text: string): void => session.store.dispatch({ type: 'system', channel, text, level: 'info' });
  const answer = await asks.ask({ member: run.member, chat: channel, want: { kind: 'take' }, computer, signal: run.signal, onAsking: () => say(`Asked on ${computer} to continue this chat there. Waiting for the answer.`) });
  if (answer.state === 'sent') return answer.text;
  if (answer.state === 'offline') throw new Error(`${computer} is offline or asleep. The chat stays here.`);
  if (answer.state === 'old') throw new Error(`Beluga on ${computer} is too old for this: they update it there, or use Continue On in the chat’s page.`);
  if (answer.state === 'not_here') throw new Error(`${computer} takes only a chat they wrote in from there. Ask them to write here from it, or to use Continue On in the chat’s page.`);
  throw new Error(answer.text);
}
