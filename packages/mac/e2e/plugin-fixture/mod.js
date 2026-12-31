/**
 * The mod: it runs inside the Beluga window. Here it adds a button to the toolbar that keeps the
 * chat on screen as a note. All it adds goes away by itself when the plugin is reloaded or turned off.
 */
export default function activate(beluga) {
  // Beluga's own parts: a button here is the button Beluga is drawn with.
  const { h, useApp, ui } = beluga;

  const keep = async (chat, project) => {
    const key = `notes:${project}`;
    const notes = (await beluga.storage.get(key)) ?? [];
    await beluga.storage.set(key, [{ at: Date.now(), text: `Look again at “${chat}”` }, ...notes]);
    beluga.toast('Kept in Field Notes', 'success');
  };

  function KeepButton() {
    // Beluga's own state, as its own parts read it. Pick only what you draw.
    const id = useApp((s) => (s.view.kind === 'workspace' ? s.view.id : undefined));
    const project = useApp((s) => s.projects.find((p) => p.root && p.workspaces.some((w) => w.id === id))?.id);
    const name = useApp((s) => s.projects.flatMap((p) => p.workspaces).find((w) => w.id === id)?.name);
    if (!project) return null;
    return h(ui.Button, { variant: 'quiet', size: 'large', onClick: () => keep(name, project) }, 'Keep as Note');
  }

  beluga.slot('toolbar.end', KeepButton);
}
