// A dialog acts on Return or Space only for a press it saw begin (B22-43): Return held on a hold-to-confirm
// step that fails fast opens its alert with the key still down, and letting go must not press the alert's
// default button. Browser buttons click on Enter keydown (and its repeats) and on Space keyup, so both are
// held back here, at the window before React or the button sees them.
const DIALOG = '[role="dialog"],[role="alertdialog"]';
const began = new Map<string, Element | null>();
const dialogOf = (e: KeyboardEvent): Element | null => (e.target instanceof Element ? e.target.closest(DIALOG) : null);
const block = (e: KeyboardEvent): void => {
  e.preventDefault();
  e.stopImmediatePropagation();
};

window.addEventListener(
  'keydown',
  (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const dlg = dialogOf(e);
    if (!e.repeat) began.set(e.key, dlg);
    else if (dlg && began.get(e.key) !== dlg) block(e);
  },
  true,
);
window.addEventListener(
  'keyup',
  (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const dlg = dialogOf(e);
    const from = began.get(e.key);
    began.delete(e.key);
    if (dlg && from !== dlg) block(e);
  },
  true,
);
