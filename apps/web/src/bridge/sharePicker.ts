/**
 * The desktop app's screen share picker window (`open_share_picker` in the desktop app): when a
 * share starts from the shortcut while another app is in front, the picker opens in a small window
 * of its own, which sends the choice back as an event and closes.
 */
export const SHARE_PICKER_EVENT = 'share-picker-choice';

/** Whether this document is the picker window, which shows only the picker */
export const isSharePickerWindow =
  !!import.meta.env.DESKTOP &&
  new URLSearchParams(window.location.search).get('window') === 'share-picker';
