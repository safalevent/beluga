import { useEffect, useState } from 'react';
import { type DocumentRead, documentLook, documentMime, kindWords, quietHtml, sizeWords } from '@beluga/core/sentinel/columns.js';
import { inertText } from '@beluga/core/sentinel/inert.js';
import type { Sentinel } from '@beluga/core/sentinel/model.js';
import { type RunMade, baseName } from '@beluga/core/sentinel/whale-file-model.js';
import { parseDelimited } from '@beluga/shared/view-spec.js';
import { Markdown } from '../../chat/Markdown.js';
import { Icon } from '../../components/Icon.js';
import { useApi } from '../../lib/beluga.js';
import { openSheet } from '../../lib/sheets.js';
import s from './files.module.css';

/** A preview takes the start of a text, and a picture up to about 6 MB. */
const TEXT_PART = 6 * 1024;
const PAGE_PART = 200 * 1024;
const PICTURE_PART = 8 * 1024 * 1024;
const ROWS = 6;
const COLUMNS = 3;

const isTable = (mime: string): boolean => mime === 'text/csv' || mime === 'text/tab-separated-values';

export const openWhaleFile = (sentinelId: string, name: string): void => openSheet({ kind: 'sentinel_document', source: 'whale', sentinelId, metric: '', column: '', name });

/**
 * A file a whale made for you, as it looks: the picture, the table's first rows, the first lines of
 * the text, the page. A click opens it whole. `stamp`: read again when it changed.
 */
export function FileCard({ item, file, stamp }: { item: Sentinel; file: RunMade; stamp?: number }) {
  const api = useApi();
  const mime = documentMime(file.name);
  const look = documentLook(mime);
  const part = look === 'image' ? PICTURE_PART : look === 'html' ? PAGE_PART : look === 'text' || look === 'markdown' || look === 'json' ? TEXT_PART : undefined;
  const [doc, setDoc] = useState<DocumentRead>();
  const [gone, setGone] = useState(false);
  useEffect(() => {
    let alive = true;
    setGone(false);
    if (part === undefined) return;
    api.sentinel.file(item.id, file.name, part).then(
      (d) => alive && setDoc(d),
      () => alive && (setDoc(undefined), setGone(true)),
    );
    return () => {
      alive = false;
    };
  }, [api, item.id, file.name, file.size, stamp, part]);
  const name = baseName(file.name);
  const shown = doc && !doc.tooBig ? preview(doc, item.friend !== undefined, name) : undefined;
  return (
    <button type="button" className={s.card} data-whale-file={file.name} title={file.name} onClick={() => openWhaleFile(item.id, file.name)}>
      {/* Only to look at: nothing in it takes a click or the keyboard. */}
      <span className={s.preview} translate="no" data-look={shown ? (isTable(mime) ? 'table' : look) : 'none'} inert aria-hidden="true">
        {shown ?? <Icon name={isTable(mime) ? 'table' : look === 'image' ? 'image' : look === 'html' ? 'globe' : 'file'} size={24} />}
      </span>
      <span className={s.about}>
        <span className={s.name} translate="no">{name}</span>
        <span className={s.kind}>{gone ? 'Can’t be read now' : `${kindWords(name, mime)} · ${sizeWords(file.size)}`}</span>
      </span>
    </button>
  );
}

function preview(doc: DocumentRead, theirs: boolean, name: string): React.ReactNode | undefined {
  const look = documentLook(doc.mime);
  if (look === 'image') return <img alt="" src={doc.base64 ? `data:${doc.mime};base64,${doc.base64}` : `data:${doc.mime};charset=utf-8,${encodeURIComponent(doc.text ?? '')}`} />;
  if (!doc.text?.trim()) return undefined;
  if (isTable(doc.mime)) return <Rows text={doc.text} tabs={doc.mime !== 'text/csv'} />;
  if (look === 'html') return doc.cut ? undefined : <iframe title={name} sandbox="" srcDoc={quietHtml(doc.text)} referrerPolicy="no-referrer" tabIndex={-1} />;
  if (look === 'markdown') return <Markdown text={theirs ? inertText(doc.text) : doc.text} />;
  return <pre>{doc.text}</pre>;
}

/** The first rows of a table, as they read. */
function Rows({ text, tabs }: { text: string; tabs: boolean }) {
  const [head = [], ...rows] = parseDelimited(text, tabs ? '\t' : ',').slice(0, ROWS + 1).map((r) => r.slice(0, COLUMNS));
  return (
    <table>
      <thead>
        <tr>
          {head.map((h, i) => (
            <th key={i}>{h}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((r, n) => (
          <tr key={n}>
            {head.map((_, i) => (
              <td key={i}>{r[i] ?? ''}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const FIRST = 4;

/** Under what it said: the files it made or changed for you then. */
export function MadeFiles({ item, made, stamp }: { item: Sentinel; made: readonly RunMade[] | undefined; stamp?: number }) {
  const [all, setAll] = useState(false);
  if (!made?.length) return null;
  const shown = all ? made : made.slice(0, FIRST);
  return (
    <div className={s.made} data-one={made.length === 1 || undefined} role="group" aria-label="Files it made">
      {shown.map((f) => (
        <FileCard key={f.name} item={item} file={f} {...(stamp !== undefined ? { stamp } : {})} />
      ))}
      {made.length > FIRST ? (
        <button type="button" className={s.more} onClick={() => setAll(!all)}>
          {all ? 'Show Fewer' : `Show All ${made.length}`}
        </button>
      ) : null}
    </div>
  );
}
