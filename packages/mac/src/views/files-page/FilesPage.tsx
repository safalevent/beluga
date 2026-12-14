import { useEffect, useState } from 'react';
import type { Places } from '@beluga/core/local-files.js';
import { Empty } from '../../components/ui.js';
import { useApi, useApp } from '../../lib/beluga.js';
import { Viewer } from '../FilesView.js';
import type { Where } from './files-page-model.js';
import { FilesSidebar } from './FilesSidebar.js';
import { LocalFolder } from './LocalFolder.js';
import { RemoteFolder } from './RemoteFolder.js';
import s from './files-page.module.css';

/** Where Files was last, so coming back opens there (for this run of the app). */
let lastWhere: Where | undefined;

/**
 * The Files page (BLG-1313): a file browser for this Mac that also holds your shared folders and
 * the ones friends share with you, synced or read-only. A file opens beside the list.
 */
export function FilesPage() {
  const api = useApi();
  const viewer = useApp((st) => st.viewer);
  const [places, setPlaces] = useState<Places>();
  const [where, setWhere] = useState<Where | undefined>(lastWhere);
  const go = (w: Where): void => {
    lastWhere = w;
    setWhere(w);
  };

  useEffect(() => {
    void api.files.places().then((p) => {
      setPlaces(p);
      setWhere((w) => w ?? (lastWhere = { kind: 'local', path: p.start }));
    });
  }, []);
  // A file of the folder left behind closes with it; the open file stays while you look around.
  const narrow = Boolean(viewer);
  const homeName = places?.places.find((p) => p.id === 'home')?.label ?? 'Home';

  return (
    <div className={s.page}>
      <FilesSidebar places={places} where={where} onGo={go} />
      <section className={`${s.main} ${narrow ? s.withViewer : ''}`} aria-label="Folder">
        {where?.kind === 'local' ? (
          <LocalFolder key={where.path} path={where.path} home={places?.home ?? ''} homeName={homeName} narrow={narrow} onGo={go} />
        ) : where?.kind === 'remote' ? (
          <RemoteFolder at={where} narrow={narrow} onGo={go} />
        ) : null}
      </section>
      {viewer ? (
        <div className={s.viewerPane}>
          <Viewer viewer={viewer} />
        </div>
      ) : where ? null : (
        <div className={s.viewerPane}>
          <Empty icon="folder" title="Opening Files…" />
        </div>
      )}
    </div>
  );
}
