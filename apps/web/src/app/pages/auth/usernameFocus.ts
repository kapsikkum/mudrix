/**
 * Whether the sign-in identifier should take focus on its own, and why.
 *
 * The password fields are replaced by a spinner while a homeserver check runs with no
 * remembered answer, and they come back when the check settles or the address stops being
 * complete enough to check. Focus therefore cannot ride on the field mounting: while the
 * server editor is open the person is typing an address there, and after they have used
 * the editor (Done, a preset) a late remount must not pull focus from where they left it.
 * Only the first natural appearance of the form on a fine-pointer device, and an explicit
 * Enter in the address box, may move focus.
 */
export type UsernameFocusIntent = 'enter' | 'initial' | null;

export interface UsernameFocusState {
  /** The identifier field is in the tree (not the checking spinner, not an SSO-only form). */
  formReady: boolean;
  editorOpen: boolean;
  /** The editor was opened at least once. */
  editorUsed: boolean;
  /** Touch-first device: never autofocus, as before. */
  coarsePointer: boolean;
  /** Enter was pressed in the address box while the field was not mounted yet. */
  enterPending: boolean;
  /** The initial focus has already been given. */
  initialGiven: boolean;
}

export function usernameFocusIntent(state: UsernameFocusState): UsernameFocusIntent {
  if (!state.formReady || state.editorOpen) return null;
  if (state.enterPending) return 'enter';
  if (!state.initialGiven && !state.editorUsed && !state.coarsePointer) return 'initial';
  return null;
}
