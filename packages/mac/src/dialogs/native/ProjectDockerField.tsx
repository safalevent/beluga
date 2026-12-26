import { type ReactNode, useState } from 'react';
import type { DockerRule, Fate, Leaving } from '@beluga/shared/docker-choice.js';
import { Field, Popup, TextInput } from '../../components/FormSheet.js';
import { toast, useApi, useBeluga } from '../../lib/beluga.js';

const FATE_WORDS: Readonly<Record<Fate, string>> = { keep: 'Keep them running', stop: 'Stop them', remove: 'Remove them' };
const UNSET: Readonly<Record<Leaving, Fate>> = { archive: 'stop', delete: 'remove' };
const OPTIONS = (Object.keys(FATE_WORDS) as Fate[]).map((value) => ({ value, label: FATE_WORDS[value] }));

/**
 * What happens to a chat's own containers when it goes (BLG-1839), in Project Settings › General. The
 * Archive and Delete dialogs' Remember for this project saves it here too.
 */
export function useDockerField(project: { readonly id: string; readonly scripts?: { readonly docker?: DockerRule } } | undefined): { readonly fields: ReactNode; readonly changed: boolean; readonly save: () => void } {
  const api = useApi();
  const { client } = useBeluga();
  const rule = project?.scripts?.docker;
  const [archive, setArchive] = useState<Fate>(rule?.archive ?? UNSET.archive);
  const [del, setDel] = useState<Fate>(rule?.delete ?? UNSET.delete);
  const keepNow = (rule?.keep ?? []).join(', ');
  const [keep, setKeep] = useState(keepNow);
  const changed = archive !== (rule?.archive ?? UNSET.archive) || del !== (rule?.delete ?? UNSET.delete) || keep !== keepNow;
  const fields = (
    <>
      <Field label="Containers, on Archive" htmlFor="docker-archive" hint="Docker containers that only the archived chat uses. One that another chat uses always stays.">
        <Popup<Fate> id="docker-archive" value={archive} onChange={setArchive} options={OPTIONS} />
      </Field>
      <Field label="Containers, on Delete" htmlFor="docker-delete" hint="Volumes stay unless you tick them in the Delete dialog.">
        <Popup<Fate> id="docker-delete" value={del} onChange={setDel} options={OPTIONS} />
      </Field>
      <Field label="Always keep" htmlFor="docker-keep" hint="Compose services or container names, with commas between them.">
        <TextInput id="docker-keep" value={keep} onChange={setKeep} mono placeholder="db, redis" />
      </Field>
    </>
  );
  return {
    fields,
    changed,
    save: () => {
      if (!project || !changed) return;
      const names = [...new Set(keep.split(',').map((k) => k.trim()).filter(Boolean))];
      const next: DockerRule = { ...(archive !== UNSET.archive ? { archive } : {}), ...(del !== UNSET.delete ? { delete: del } : {}), ...(names.length ? { keep: names } : {}) };
      api.projects.setDocker(project.id, Object.keys(next).length ? next : null).catch((err: unknown) => toast(client, err instanceof Error ? err.message : String(err), 'error'));
    },
  };
}
