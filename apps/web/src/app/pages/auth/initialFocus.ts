/**
 * Whether the sign-in form may put initial focus in the username field.
 *
 * Focus is a one-time courtesy for landing on the page, never a standing claim: the field
 * mounts and unmounts as the typed homeserver's capabilities come and go (a half-typed
 * address has none, so the password form appears; a checked OAuth-only server hides it).
 * React's `autoFocus` fires on every such mount, so typing the first character of a custom
 * homeserver could mount the username field and steal the rest of the typing (#432, both
 * desktop engines and the web share this form). The gate refuses while the server editor
 * is open or anything else holds focus, and the caller settles after the first chance.
 */
export function mayAutofocusUsername(options: {
  /** Initial focus was already taken or deliberately given up. */
  settled: boolean;
  /** The password form (and so the username field) is shown. */
  hasPassword: boolean;
  /** Touch devices keep focus off fields: no keyboard summoned on landing. */
  coarsePointer: boolean;
  /** The homeserver editor is open; its address box owns focus. */
  pickerOpen: boolean;
  /** Some other element (the server box, its Change button, …) currently holds focus. */
  focusHeldElsewhere: boolean;
}): boolean {
  return (
    !options.settled &&
    options.hasPassword &&
    !options.coarsePointer &&
    !options.pickerOpen &&
    !options.focusHeldElsewhere
  );
}
