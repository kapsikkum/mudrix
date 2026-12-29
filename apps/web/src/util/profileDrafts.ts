/**
 * Merging refetched profile fields into the settings drafts.
 *
 * Saving one part of the profile (banner, bio, style) invalidates the whole profile query, so
 * a refetch lands while the user may still be editing another part in the same view. Seeding
 * every draft from every refetch would silently revert those edits. Instead a field takes the
 * new server value only when its draft still equals the previous server value (clean); a dirty
 * draft is preserved. First load / account change seeds everything (see the callers), and a
 * successful save resets the saved fields explicitly.
 */
import {
  formatPronouns,
  parsePronounsInput,
  sanitizeBio,
  type ExtendedProfileFields,
} from './profileFields';
import { normalizeHex } from './profileCosmetics';

export interface ExtendedProfileDraft {
  bio: string;
  pronouns: string;
  timezone: string;
}

export function extendedDraftFromFields(fields: ExtendedProfileFields): ExtendedProfileDraft {
  return {
    bio: fields.bio,
    pronouns: formatPronouns(fields.pronouns),
    timezone: fields.timezone ?? '',
  };
}

export function mergeExtendedDraft(
  prevFields: ExtendedProfileFields,
  nextFields: ExtendedProfileFields,
  draft: ExtendedProfileDraft
): ExtendedProfileDraft {
  return {
    bio: sanitizeBio(draft.bio) !== prevFields.bio ? draft.bio : nextFields.bio,
    pronouns:
      formatPronouns(parsePronounsInput(draft.pronouns)) !== formatPronouns(prevFields.pronouns)
        ? draft.pronouns
        : formatPronouns(nextFields.pronouns),
    timezone:
      draft.timezone !== (prevFields.timezone ?? '') ? draft.timezone : (nextFields.timezone ?? ''),
  };
}

function accentIsDirty(draftAccent: string, serverAccent: string | null): boolean {
  // An invalid colour is still an edit: it normalises to null, which must not read as "clean"
  // just because the server value is also null.
  if (draftAccent.trim() !== '' && normalizeHex(draftAccent) === null) {
    return normalizeHex(serverAccent) !== null || draftAccent.trim() !== '';
  }
  return normalizeHex(draftAccent) !== serverAccent;
}

/** The accent draft after a refetch: an edited colour stays, an untouched one follows the server */
export function mergeAccentDraft(
  prevAccent: string | null,
  nextAccent: string | null,
  draft: string
): string {
  return accentIsDirty(draft, prevAccent) ? draft : (nextAccent ?? '');
}
