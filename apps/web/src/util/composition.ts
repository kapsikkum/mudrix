const EDITING_KEYS = new Set(['Enter', 'Escape', 'Tab', 'ArrowUp', 'ArrowDown']);

type CompositionKey = Pick<KeyboardEvent, 'key' | 'isComposing' | 'keyCode'>;

/** Whether a key goes to an input method (Japanese, Chinese, Korean...) rather than to the app. */
export function belongsToInputMethod(e: CompositionKey): boolean {
  // Safari ends the composition before the key that confirmed it arrives, and only marks it by code
  // eslint-disable-next-line @typescript-eslint/no-deprecated
  return EDITING_KEYS.has(e.key) && (e.isComposing || e.keyCode === 229);
}

/** Picking a word from an input method's list must not also send the message or close the dialog. */
export function installCompositionGuard(): void {
  window.addEventListener(
    'keydown',
    (e) => {
      if (belongsToInputMethod(e)) e.stopImmediatePropagation();
    },
    true
  );
}
