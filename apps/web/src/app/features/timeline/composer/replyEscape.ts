/**
 * What one Escape press in the message box should do about the reply being composed.
 *
 * Menus, pickers and dialogs register higher Escape layers (see `escapeLayers`): the first
 * press closes the topmost of those and leaves the reply alone. Only when nothing sits above
 * the composer does Escape cancel the reply target. The draft text is kept either way, so the
 * composer then shows a notice that it will be sent as a regular message, until it is sent.
 */
export type ReplyEscapeAction = 'close-layer-first' | 'cancel-reply' | 'none';

export interface ReplyEscapeInput {
  key: string;
  isComposing?: boolean;
  /** A field or layer already used this press. */
  defaultPrevented?: boolean;
  /** A reply target is currently attached to the draft. */
  hasReply: boolean;
  /** A menu, picker or dialog above the composer will take this Escape press. */
  hasEscapeLayer: boolean;
}

export function replyEscapeAction(input: ReplyEscapeInput): ReplyEscapeAction {
  if (input.key !== 'Escape' || input.isComposing || input.defaultPrevented) return 'none';
  if (input.hasEscapeLayer) return 'close-layer-first';
  return input.hasReply ? 'cancel-reply' : 'none';
}

/**
 * Whether to keep telling the user their draft lost its reply target: from the Escape that
 * removed it until the draft is sent or emptied, or a new reply attaches.
 */
export function showReplyCancelledNotice(input: {
  cancelled: boolean;
  hasReply: boolean;
  hasDraft: boolean;
}): boolean {
  return input.cancelled && !input.hasReply && input.hasDraft;
}

/**
 * The cancelled flag after the draft changes: once the draft is empty (sent or deleted) the
 * flag clears, so the notice does not leak into the next, unrelated draft in the same room;
 * a new reply target clears it too. Otherwise it carries over.
 */
export function nextReplyCancelled(input: {
  cancelled: boolean;
  hasReply: boolean;
  hasDraft: boolean;
}): boolean {
  if (input.hasReply || !input.hasDraft) return false;
  return input.cancelled;
}
