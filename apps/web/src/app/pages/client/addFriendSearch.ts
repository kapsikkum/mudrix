/**
 * Which typed text in the Add friend search may open a profile: a full Matrix ID
 * (`@local:domain`) that is not our own. A bare name only ever opens a profile by
 * picking a directory suggestion, never by submitting the raw text — the profile
 * popup reads a user id, so handing it a name would open nothing.
 */
export function isFullUserId(value: string): boolean {
  const id = value.trim();
  if (!id.startsWith('@') || /\s/.test(id)) return false;
  const colon = id.indexOf(':');
  // `@:domain` has no local part; `@local:` has no domain.
  return colon > 1 && colon < id.length - 1;
}

/** The user id a typed query may open a profile for, or null when it may not. */
export function typedProfileUserId(
  query: string,
  myId: string | null | undefined
): string | null {
  const id = query.trim();
  if (!isFullUserId(id)) return null;
  if (myId && id === myId) return null;
  return id;
}

/** Whether a picked user's profile may open: somebody, and never ourselves. */
export function canOpenProfileFor(
  userId: string | null | undefined,
  myId: string | null | undefined
): boolean {
  if (!userId) return false;
  return !myId || userId !== myId;
}
