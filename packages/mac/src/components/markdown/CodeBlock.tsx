import { useEffect, useRef, useState } from 'react';
import { Icon } from '../Icon.js';
import { Tip, cx } from '../ui.js';
import { copyText } from '../../lib/copy.js';
import { CodeLines } from './CodeLines.js';
import c from './code.module.css';

/**
 * "Copied" for a moment after a copy button is pressed (text, or a copy of its own, like a table's).
 * The button says it itself: the Mac draws no toasts. The third value is true when the copy failed.
 */
export function useCopied(): [boolean, (what: string | (() => Promise<unknown>)) => void, boolean] {
  const [result, setResult] = useState<'copied' | 'failed'>();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = (what: string | (() => Promise<unknown>)): void => {
    const show = (next: 'copied' | 'failed'): void => {
      setResult(next);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setResult(undefined), 1400);
    };
    (typeof what === 'string' ? copyText(what) : what()).then(
      () => show('copied'),
      (err: unknown) => {
        console.error('Copy failed', err);
        show('failed');
      },
    );
  };
  return [result === 'copied', copy, result === 'failed'];
}

/** A fenced code block in a document: colored, with its language, soft wrap and Copy on hover. */
export function CodeBlock({ code, lang }: { code: string; lang?: string | undefined }) {
  const [wrap, setWrap] = useState(false);
  const [copied, copy] = useCopied();
  return (
    <div className={c.block}>
      <div className={c.tools}>
        {lang ? <span className={c.lang}>{lang}</span> : null}
        <Tip label={wrap ? 'Don’t wrap long lines' : 'Wrap long lines'}>
          <button type="button" className={cx(c.tool, wrap && c.toolOn)} aria-label="Wrap long lines" aria-pressed={wrap} onClick={() => setWrap(!wrap)}>
            <Icon name="wrap" size={12} />
          </button>
        </Tip>
        <button type="button" className={c.tool} aria-label="Copy code" onClick={() => copy(code)}>
          <Icon name={copied ? 'check' : 'copy'} size={12} />
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <CodeLines text={code} lang={lang} wrap={wrap} />
    </div>
  );
}
