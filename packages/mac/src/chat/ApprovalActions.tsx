import type { Approval } from '@beluga/core/store.js';
import { alwaysChoices } from '@beluga/core/approval-choices.js';
import { Button, Tip } from '../components/ui.js';
import { useApi } from '../lib/beluga.js';
import s from './approval-actions.module.css';

/** Hints on the Always buttons that had them; any other Always has none. */
const TIPS = {
  secretProject: 'Your agent does this in this project without asking. Change it in Settings › Environment.',
  secretAll: 'In every project. Change it in Settings › Environment.',
  chrome: 'Your agent uses Chrome in this project without asking. Change it in Settings › People & access.',
} as const;

/**
 * An approval's buttons, drawn from the approval itself (B2-137): the first card, its "Also waiting
 * for you" rows and the Inspector's Needs you rows use this, so each offers the same choices.
 */
export function ApprovalActions({ approval: a, primary = true }: { approval: Approval; primary?: boolean }) {
  const api = useApi();
  const answer = (to: 'yes' | 'no' | 'always' | 'project') => () => void api.host.answerApproval(to, a.id);
  const asked = a.kind === 'secret' || a.once;
  const [yes, no] = a.kind === 'chain' ? ['Continue', 'Stop'] : a.kind === 'secret' ? ['Allow once', 'Don’t allow'] : a.once ? ['Allow once', 'Decline'] : ['Allow', 'Deny'];
  return (
    <>
      <Button size="small" variant={primary ? 'primary' : 'plain'} onClick={answer('yes')}>
        {yes}
      </Button>
      {alwaysChoices(a).map((c) => {
        const tip = a.kind === 'secret' ? (c.answer === 'project' ? TIPS.secretProject : TIPS.secretAll) : asked ? TIPS.chrome : undefined;
        const button = (
          <Button key={c.answer} size="small" variant={a.kind === 'secret' && c.answer === 'always' ? 'quiet' : 'plain'} className={s.always} aria-label={c.label} {...(tip ? {} : { title: c.label })} onClick={answer(c.answer)}>
            {c.label}
          </Button>
        );
        return tip ? (
          <Tip key={c.answer} label={tip}>
            {button}
          </Tip>
        ) : (
          button
        );
      })}
      <Button size="small" variant="quiet" onClick={answer('no')}>
        {no}
      </Button>
    </>
  );
}
