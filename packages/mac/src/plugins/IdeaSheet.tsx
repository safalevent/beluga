import { useState } from 'react';
import type { PluginView } from '@beluga/plugins/model.js';
import { Field, FormSheet, TextArea, TextInput } from '../components/FormSheet.js';
import { Button, Segmented } from '../components/ui.js';
import { useActions } from '../lib/actions.js';
import { toast, useBeluga } from '../lib/beluga.js';
import { GITHUB_URL } from '../lib/support.js';
import { openExternal } from '../lib/system.js';
import { changePlugin, putWords, startBuilding } from './builder.js';
import { ideaIssueUrl, nameFrom } from './idea.js';
import s from './plugins.module.css';

type Who = 'me' | 'everyone';

/**
 * Something you want Beluga to do. One question decides: good for everyone goes to Beluga itself, as
 * an issue or a pull request; a need of your own becomes a plugin, and your agent builds it.
 */
export function IdeaSheet({ close }: { close: () => void }) {
  const { home, ui } = useBeluga();
  const actions = useActions();
  const [idea, setIdea] = useState('');
  const [who, setWho] = useState<Who>();
  const [named, setNamed] = useState<string>();
  const name = named ?? nameFrom(idea);
  const make = async (): Promise<void> => {
    const { id } = (await home.api.plugins.create(null, name)) as { id: string };
    const find = (): PluginView | undefined => home.store.getState().plugins.items.find((p) => p.id === id);
    const made = find();
    if (!made) throw new Error('The plugin was made, but Beluga can’t see it. Look in Settings › Plugins.');
    // The new plugin is Beluga's own starter, and this sheet says what it can do: your click is the yes to it.
    await home.api.plugins.allow(id, [...made.abilities]);
    close();
    ui.patch({ settings: undefined });
    changePlugin(actions, find() ?? made);
    await startBuilding(home, made, idea.trim()).catch((err: unknown) => {
      putWords(id, idea.trim());
      toast(home, err instanceof Error ? err.message : String(err), 'error');
    });
  };
  return (
    <FormSheet
      title="What should Beluga do for you?"
      icon="wand"
      submitLabel={who === 'everyone' ? 'Write the Issue…' : 'Make the Plugin'}
      canSubmit={Boolean(idea.trim() && who && (who === 'everyone' || name.trim()))}
      onSubmit={async () => {
        if (who === 'me') return make();
        await openExternal(ideaIssueUrl(GITHUB_URL, idea));
        close();
      }}
      onCancel={close}
      {...(who === 'everyone'
        ? {
            footer: (
              <Button variant="quiet" size="large" onClick={() => void openExternal(`${GITHUB_URL}#development`)}>
                Build It Yourself
              </Button>
            ),
          }
        : {})}
    >
      <Field label="Your idea" htmlFor="idea">
        <TextArea id="idea" data-autofocus rows={4} maxLength={4000} value={idea} onChange={setIdea} placeholder="A page with my open pull requests, the ones that wait for me first" />
      </Field>
      <Field label="Who is it for?">
        <Segmented<Who | ''>
          radio
          size="large"
          label="Who is it for?"
          value={who ?? ''}
          onChange={(v) => setWho(v || undefined)}
          options={[
            { value: 'me', label: 'Only Me', icon: 'person' },
            { value: 'everyone', label: 'Everyone', icon: 'people' },
          ]}
        />
      </Field>
      {who === 'me' ? (
        <Field label="Name" htmlFor="idea-name">
          <TextInput id="idea-name" maxLength={40} value={name} onChange={setNamed} />
        </Field>
      ) : null}
      <p className={s.ideaNote}>
        {who === 'me'
          ? 'Beluga adds a plugin and your agent builds it while you watch. It starts with a page of its own, and sees your projects and chats: their names, their folders and who works. It asks you before it can do more.'
          : who === 'everyone'
            ? 'It belongs in Beluga itself. This opens an issue on GitHub with your words in it: read it there, then send it. If you can build it, open a pull request.'
            : 'A need of your own becomes a plugin. An idea that helps everyone is better in Beluga itself.'}
      </p>
    </FormSheet>
  );
}
