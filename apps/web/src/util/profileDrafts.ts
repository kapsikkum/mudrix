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
import { normalizeHex, type MudrixCosmetics } from './profileCosmetics';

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

export interface ProfileStyleDraft {
  accent: string;
  decoration: MudrixCosmetics['avatarDecoration'];
  effect: MudrixCosmetics['profileEffect'];
  nameplate: MudrixCosmetics['nameplate'];
  profileFrame: MudrixCosmetics['profileFrame'];
}

export function styleDraftFromFields(fields: MudrixCosmetics): ProfileStyleDraft {
  return {
    accent: fields.accent ?? '',
    decoration: fields.avatarDecoration,
    effect: fields.profileEffect,
    nameplate: fields.nameplate,
    profileFrame: fields.profileFrame,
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

export function mergeStyleDraft(
  prevFields: MudrixCosmetics,
  nextFields: MudrixCosmetics,
  draft: ProfileStyleDraft
): ProfileStyleDraft {
  return {
    accent: accentIsDirty(draft.accent, prevFields.accent)
      ? draft.accent
      : (nextFields.accent ?? ''),
    decoration:
      draft.decoration !== prevFields.avatarDecoration
        ? draft.decoration
        : nextFields.avatarDecoration,
    effect: draft.effect !== prevFields.profileEffect ? draft.effect : nextFields.profileEffect,
    nameplate:
      JSON.stringify(draft.nameplate) !== JSON.stringify(prevFields.nameplate)
        ? draft.nameplate
        : nextFields.nameplate,
    profileFrame:
      JSON.stringify(draft.profileFrame) !== JSON.stringify(prevFields.profileFrame)
        ? draft.profileFrame
        : nextFields.profileFrame,
  };
}
