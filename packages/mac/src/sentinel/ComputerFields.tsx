import { BATTERY_LOW, type ComputerTrigger, DISK_LOW_GB, FILE_KINDS, type Trigger } from '@beluga/core/sentinel/model.js';
import { FolderInput, TextInput } from '../components/FormSheet.js';
import { Select } from '../components/Select.js';
import { useDraft } from './use-draft.js';
import s from './sentinel.module.css';

/** What the chosen thing on this computer needs said (docs/sentinel-bots.md): which folder and which files, which app, how low. */
export function ComputerFields({ t, set }: { t: ComputerTrigger; set: (t: Trigger) => void }) {
  switch (t.what) {
    case 'file-added':
      return <FileFields t={t} set={set} />;
    case 'app-opened':
    case 'app-quit':
      return <AppField t={t} set={set} />;
    case 'battery-low':
      return <Amount label="At or under" name="How low the battery is" value={t.percent ?? BATTERY_LOW} choices={[5, 10, 20, 30, 50]} words={(n) => `${n}%`} onPick={(percent) => set({ ...t, percent })} />;
    case 'disk-low':
      return <Amount label="Less free than" name="How little is free" value={t.freeGb ?? DISK_LOW_GB} choices={[5, 10, 20, 50, 100]} words={(n) => `${n} GB`} onPick={(freeGb) => set({ ...t, freeGb })} />;
    default:
      return null;
  }
}

const ANY = 'any';
const OWN = 'own';

function FileFields({ t, set }: { t: ComputerTrigger; set: (t: Trigger) => void }) {
  const folder = useDraft(t.folder ?? '', (v) => v.trim() !== (t.folder ?? '') && set({ ...t, folder: v.trim() }));
  const match = useDraft(t.match ?? '', (v) => v.trim() !== (t.match ?? '') && set({ ...t, match: v.trim() || '*' }));
  const kind = t.match === undefined ? ANY : (FILE_KINDS.find((k) => k.match === t.match)?.match ?? OWN);
  const pick = (v: string): void => {
    const { match: _m, ...rest } = t;
    set(v === ANY ? rest : { ...rest, match: v === OWN ? '*' : v });
  };
  return (
    <>
      <div className={s.controlRow}>
        <span className={s.controlLabel}>Folder</span>
        <span className={s.grow} onBlur={folder.flush}>
          <FolderInput value={folder.text} onChange={folder.change} title="Choose the folder to watch" placeholder="~/Downloads" />
        </span>
      </div>
      <div className={s.controlRow}>
        <span className={s.controlLabel}>Which files</span>
        <Select label="Which files" size="small" value={kind} options={[{ value: ANY, label: 'Any file' }, ...FILE_KINDS.map((k) => ({ value: k.match, label: k.label })), { value: OWN, label: 'By name…', description: 'With * for any words: invoice*, *.sketch' }]} onChange={pick} />
        {kind === OWN ? <TextInput className={s.shortField} value={match.text} onChange={match.change} onBlur={match.flush} mono placeholder="invoice*, *.sketch" aria-label="The file’s name" /> : null}
      </div>
    </>
  );
}

function AppField({ t, set }: { t: ComputerTrigger; set: (t: Trigger) => void }) {
  const app = useDraft(t.app ?? '', (v) => v.trim() !== (t.app ?? '') && set({ ...t, app: v.trim() }));
  return (
    <div className={s.controlRow}>
      <span className={s.controlLabel}>App</span>
      <TextInput className={s.shortField} value={app.text} onChange={app.change} onBlur={app.flush} placeholder="Figma" aria-label="The app’s name, as its icon shows it" />
    </div>
  );
}

function Amount({ label, name, value, choices, words, onPick }: { label: string; name: string; value: number; choices: readonly number[]; words: (n: number) => string; onPick: (n: number) => void }) {
  const all = choices.includes(value) ? choices : [...choices, value].sort((a, b) => a - b);
  return (
    <div className={s.controlRow}>
      <span className={s.controlLabel}>{label}</span>
      <Select label={name} size="small" value={String(value)} options={all.map((n) => ({ value: String(n), label: words(n) }))} onChange={(v) => onPick(Number(v))} />
    </div>
  );
}
