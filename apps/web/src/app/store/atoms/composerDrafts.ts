import { atom } from 'jotai';
import type { Descendant } from 'slate';

/**
 * Unsent composer text per room and thread, kept while switching between them this session. The
 * map belongs to the session's store (`SessionProvider`), so a draft never reaches another account:
 * on Linux an account change no longer reloads the page, which used to clear it.
 */
export const composerDraftsAtom = atom(() => new Map<string, Descendant[]>());
